"""Static Python graph facts. Reads only the orchestrator's JSON, never imports target code."""
from __future__ import annotations

import ast
import hashlib
import json
import re
import sys
import symtable
from urllib.parse import urlsplit
from dataclasses import dataclass, field
from pathlib import PurePosixPath

VERSION = "py-0.6"
MAX_INPUT = 128 * 1024 * 1024
MAX_NODES = 1_000_000
MAX_FILE_NODES = 100_000
HTTP_CLIENT_APIS = {p+"."+v for p in ("requests","httpx") for v in ("get","post","put","patch","delete","head","options")}


def digest(*parts):
    return hashlib.sha256("\0".join(map(str, parts)).encode("utf-8")).hexdigest()


@dataclass(eq=False)
class Scope:
    node: ast.AST
    symbol: dict
    file: File
    parent: Scope | None
    kind: str
    bindings: dict = field(default_factory=dict)
    globals: set = field(default_factory=set)
    nonlocals: set = field(default_factory=set)
    dynamic: bool = False

    def bind(self, name, kind="unknown", value=None, uncertain=False):
        self.bindings.setdefault(name, []).append((kind, value, uncertain))


@dataclass(eq=False)
class File:
    source: dict
    text: str
    tree: ast.Module
    names: list[str]
    package: bool
    root: Scope | None = None
    scopes: dict = field(default_factory=dict)
    symbols: list = field(default_factory=list)
    edges: list = field(default_factory=list)
    boundaries: dict = field(default_factory=dict)
    diagnostics: list = field(default_factory=list)
    ordinals: dict = field(default_factory=dict)
    http_count: int = 0

    def __post_init__(self):
        self.lines = re.split(r'\r\n|\r|\n', self.text)
        self.future_annotations = any(
            isinstance(stmt, ast.ImportFrom) and stmt.module == "__future__"
            and any(a.name == "annotations" for a in stmt.names)
            for stmt in self.tree.body
        )

    def position(self, line, byte):
        raw = self.lines[line - 1].encode("utf-8") if line <= len(self.lines) else b""
        prefix = raw[:byte].decode("utf-8")
        return {"line": line, "column": len(prefix.encode("utf-16-le")) // 2 + 1}

    def span(self, node):
        if isinstance(node, ast.Module):
            tail = self.lines[-1]
            return {"start": {"line": 1, "column": 1},
                    "end": {"line": len(self.lines),
                            "column": len(tail.encode("utf-16-le")) // 2 + 1}}
        return {"start": self.position(node.lineno, node.col_offset),
                "end": self.position(node.end_lineno, node.end_col_offset)}

    def symbol(self, node, kind, name, parent=None, **attrs):
        q = parent["qualifiedName"] + "." + name if parent else name
        key = (q, kind)
        ordinal = self.ordinals.get(key, 0)
        self.ordinals[key] = ordinal + 1
        symbol = {"id": "sym:py:" + digest(self.source["fileId"], q, kind, ordinal),
                  "fileId": self.source["fileId"], "kind": kind, "name": name,
                  "qualifiedName": q, "parentId": parent["id"] if parent else None,
                  "span": self.span(node), "attributes": attrs}
        self.symbols.append(symbol)
        if parent:
            self.edge(node, parent, symbol, "contains", "resolved", "A-04", "Lexical declaration")
        return symbol

    def boundary(self, label, reason, external=False):
        kind = "external" if external else "unresolved"
        # Keep unresolved sites in their own file rather than merging homonyms globally.
        key = "boundary:py:" + digest(self.source["fileId"], kind, label, reason)
        self.boundaries.setdefault(key, {"id": key, "kind": kind, "label": label,
                                         "expression": label, "reason": reason})
        return self.boundaries[key]

    def edge(self, node, origin, target, kind, resolution, rule, reason):
        span = self.span(node)
        key = "edge:py:" + digest(self.source["fileId"], origin["id"], target["id"], kind,
                                  span["start"]["line"], span["start"]["column"],
                                  span["end"]["line"], span["end"]["column"])
        self.edges.append({"id": key, "fromId": origin["id"], "toId": target["id"],
                           "kind": kind, "resolution": resolution, "attributes": {},
                           "evidence": [{"fileId": self.source["fileId"], "sourceHash": self.source["contentHash"],
                                         "span": span, "ruleId": rule, "adapterVersion": VERSION, "rationale": reason}]})


def module_names(path):
    parts = list(PurePosixPath(path).parts)
    package = parts[-1] == "__init__.py"
    if package:
        parts.pop()
    else:
        parts[-1] = parts[-1][:-3]
    names = []
    if parts and all(p.isidentifier() for p in parts):
        names.append(".".join(parts))
    if len(parts) > 1 and parts[0] == "src" and all(p.isidentifier() for p in parts[1:]):
        names.append(".".join(parts[1:]))
    return names, package


def expression(node, depth=0):
    if depth > 10:
        return "<expression>"
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return expression(node.value, depth + 1) + "." + node.attr
    if isinstance(node, ast.Call):
        return expression(node.func, depth + 1) + "()"
    return "<" + type(node).__name__ + ">"


def directives(nodes, scope):
    """Collect global/nonlocal in this block before binding names."""
    stack = list(nodes)
    while stack:
        node = stack.pop()
        if isinstance(node, ast.Global):
            scope.globals.update(node.names)
        elif isinstance(node, ast.Nonlocal):
            scope.nonlocals.update(node.names)
        elif not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            stack.extend(ast.iter_child_nodes(node))


def args_names(args):
    for arg in [*args.posonlyargs, *args.args, *args.kwonlyargs, args.vararg, args.kwarg]:
        if arg is not None:
            yield arg.arg


def header(node, include_annotations):
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
        a = node.args
        yield from a.defaults
        yield from (x for x in a.kw_defaults if x is not None)
        for arg in [*a.posonlyargs, *a.args, *a.kwonlyargs, a.vararg, a.kwarg]:
            if include_annotations and arg and arg.annotation:
                yield arg.annotation
        if not isinstance(node, ast.Lambda):
            yield from node.decorator_list
            if include_annotations and node.returns:
                yield node.returns
    else:
        yield from node.decorator_list
        yield from node.bases
        yield from node.keywords


FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)
DEFINITIONS = (*FUNCTIONS, ast.ClassDef)
COMPREHENSIONS = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
CONDITIONAL = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.Try, ast.TryStar, ast.Match, ast.With, ast.AsyncWith)


def build(file):
    root_symbol = file.symbol(file.tree, "module", file.source["relativePath"], declarationOnly=False)
    root = Scope(file.tree, root_symbol, file, None, "module")
    file.root = root
    file.scopes[file.tree] = root
    directives(file.tree.body, root)

    def collect(node, scope, uncertain=False):
        if isinstance(node, DEFINITIONS):
            for part in header(node, not scope.file.future_annotations):
                collect(part, scope, uncertain)
            if isinstance(node, ast.ClassDef):
                kind, name, skind = "class", node.name, "class"
            elif isinstance(node, ast.Lambda):
                kind, name, skind = "closure", "<lambda>", "function"
            else:
                kind = "constructor" if scope.kind == "class" and node.name == "__init__" else "method" if scope.kind == "class" else "function"
                name, skind = node.name, "function"
            type_params = getattr(node, "type_params", [])
            if type_params:
                file.diagnostics.append({"severity": "warning", "code": "PY_TYPE_SCOPE_PARTIAL",
                                         "fileId": file.source["fileId"], "message": "Generic type parameter scope is conservative", "recoverable": True})
            decorated = bool(getattr(node, "decorator_list", []))
            symbol = file.symbol(node, kind, name, scope.symbol, declarationOnly=False,
                                 asyncFunction=isinstance(node, ast.AsyncFunctionDef), decorated=decorated)
            child = Scope(node, symbol, file, scope, skind)
            file.scopes[node] = child
            for param in type_params:
                if isinstance(getattr(param, "name", None), str):
                    child.bind(param.name)
            if not isinstance(node, ast.Lambda):
                scope.bind(name, "symbol", child, uncertain or decorated)
            if isinstance(node, FUNCTIONS):
                for name in args_names(node.args):
                    child.bind(name, "parameter")
                if scope.kind == "class" and not isinstance(node, ast.Lambda):
                    first = [*node.args.posonlyargs, *node.args.args]
                    decorators = [expression(x) for x in node.decorator_list]
                    if first and "staticmethod" not in decorators:
                        child.bindings[first[0].arg] = [("receiver", scope, True)]
            body = [node.body] if isinstance(node, ast.Lambda) else node.body
            directives(body, child)
            for part in body:
                collect(part, child)
            return
        if isinstance(node, COMPREHENSIONS):
            # First iterable is evaluated in the enclosing scope.
            collect(node.generators[0].iter, scope, uncertain)
            child = Scope(node, scope.symbol, file, scope, "comprehension")
            file.scopes[node] = child
            for i, gen in enumerate(node.generators):
                if i:
                    collect(gen.iter, child, True)
                collect(gen.target, child, True)
                for cond in gen.ifs:
                    collect(cond, child, True)
            for part in ([node.key, node.value] if isinstance(node, ast.DictComp) else [node.elt]):
                collect(part, child, True)
            # A walrus can mutate an enclosing binding; be conservative.
            for part in ast.walk(node):
                if isinstance(part, ast.NamedExpr) and isinstance(part.target, ast.Name):
                    scope.bind(part.target.id)
            return
        if isinstance(node, ast.Import):
            for alias in node.names:
                scope.bind(alias.asname or alias.name.split(".")[0], "module", alias.name if alias.asname else alias.name.split(".")[0], uncertain)
            return
        if isinstance(node, ast.ImportFrom):
            for alias in node.names:
                if alias.name == "*":
                    scope.dynamic = True
                else:
                    scope.bind(alias.asname or alias.name, "from", (node.level, node.module, alias.name), uncertain)
            return
        if isinstance(node, getattr(ast, "TypeAlias", ())):
            if isinstance(node.name, ast.Name):
                scope.bind(node.name.id)
            return
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            value = node.value
            if len(targets) == 1 and isinstance(targets[0], ast.Name) and value is not None:
                kind = "alias" if isinstance(value, (ast.Name, ast.Attribute)) else "instance" if isinstance(value, ast.Call) else "unknown"
                collect(value, scope, uncertain)
                if isinstance(value, ast.Lambda):
                    scope.bind(targets[0].id, "symbol", file.scopes[value], True)
                else:
                    scope.bind(targets[0].id, kind, value, True)
                if isinstance(node, ast.AnnAssign) and not file.future_annotations and scope.kind in ("module", "class"):
                    collect(node.annotation, scope, uncertain)
                return
        if isinstance(node, ast.AnnAssign):
            collect(node.target, scope, uncertain)
            if node.value is not None:
                collect(node.value, scope, uncertain)
            if not file.future_annotations and scope.kind in ("module", "class"):
                collect(node.annotation, scope, uncertain)
            return
        if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            scope.bind(node.id)
        if isinstance(node, ast.ExceptHandler) and node.name:
            scope.bind(node.name)
        if isinstance(node, (ast.MatchAs, ast.MatchStar)) and node.name:
            scope.bind(node.name)
        if isinstance(node, ast.MatchMapping) and node.rest:
            scope.bind(node.rest)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ("exec", "eval", "globals", "locals"):
            scope.dynamic = True
        if isinstance(node, ast.NamedExpr) and scope.kind == "comprehension":
            scope.dynamic = True
        for part in ast.iter_child_nodes(node):
            collect(part, scope, uncertain or isinstance(node, CONDITIONAL))

    for stmt in file.tree.body:
        collect(stmt, root)
    # Writes in global/nonlocal scopes invalidate the outer binding, not a synthetic local.
    for scope in file.scopes.values():
        if scope is root:
            continue
        for name in scope.globals | scope.nonlocals:
            if name not in scope.bindings:
                continue
            outer = root if name in scope.globals else scope.parent
            if name in scope.nonlocals:
                while outer and (outer.kind == "class" or name not in outer.bindings):
                    outer = outer.parent
            if outer:
                outer.bind(name)
    if any(scope.dynamic for scope in file.scopes.values()):
        root.dynamic = True
    return root


@dataclass
class Target:
    kind: str
    value: object
    inferred: bool = False


class Resolver:
    def __init__(self, files):
        self.modules = {}
        self.namespaces = set()
        for file in files:
            for name in file.names:
                self.modules.setdefault(name, []).append(file)
                parts = name.split(".")
                self.namespaces.update(".".join(parts[:i]) for i in range(1, len(parts)))

    def normalize_overloads(self, file):
        """Only adjacent module-level typing overload stubs plus one implementation.

        Keep declarations in the graph but do not treat stubs as callable bodies.
        Reject ambiguous imports, conditional definitions, reassignment, decorators
        on the implementation and local modules named typing/typing_extensions.
        """
        root = file.root
        if root.dynamic or file.source["parseStatus"] != "parsed":
            return
        imports = {}
        for stmt in file.tree.body:
            if isinstance(stmt, ast.Import):
                for item in stmt.names:
                    if item.name in ("typing", "typing_extensions"):
                        imports[item.asname or item.name] = stmt.lineno
            elif isinstance(stmt, ast.ImportFrom) and not stmt.level and stmt.module in ("typing", "typing_extensions"):
                for item in stmt.names:
                    if item.name == "overload":
                        imports[item.asname or item.name] = stmt.lineno

        if not imports:
            return

        # Reject observed mutation or escape of the imported module alias.
        # Attribute reads (typing.Iterator, typing.overload, etc.) are normal.
        module_aliases = {name for name in imports
                          if len(root.bindings.get(name, [])) == 1
                          and root.bindings[name][0][0] == "module"}
        unsafe = set()
        for parent in ast.walk(file.tree):
            for child in ast.iter_child_nodes(parent):
                if not isinstance(child, ast.Name) or child.id not in module_aliases:
                    continue
                if (not isinstance(parent, ast.Attribute) or parent.value is not child
                        or not isinstance(parent.ctx, ast.Load)
                        or parent.attr in ("__dict__", "__class__")):
                    unsafe.add(child.id)

        def is_stub(node):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or len(node.decorator_list) != 1:
                return False
            decorator = node.decorator_list[0]
            base = decorator.value if isinstance(decorator, ast.Attribute) else decorator
            if not isinstance(base, ast.Name) or base.id in unsafe or imports.get(base.id, node.lineno) >= node.lineno:
                return False
            if self.imported_api(decorator, root) not in ("typing.overload", "typing_extensions.overload"):
                return False
            return len(node.body) == 1 and isinstance(node.body[0], ast.Expr) and isinstance(node.body[0].value, ast.Constant) and node.body[0].value.value is Ellipsis

        body = file.tree.body
        i = 0
        while i < len(body):
            first = body[i]
            if not is_stub(first):
                i += 1
                continue
            j = i + 1
            while j < len(body) and is_stub(body[j]) and body[j].name == first.name and type(body[j]) is type(first):
                j += 1
            impl = body[j] if j < len(body) else None
            if isinstance(impl, type(first)) and impl.name == first.name and not impl.decorator_list:
                expected = [file.scopes[n] for n in body[i:j+1]]
                actual = root.bindings.get(first.name, [])
                if (len(actual) == len(expected) and all(kind == "symbol" and value is scope
                        for (kind, value, _), scope in zip(actual, expected))
                        and not actual[-1][2]):
                    for stub in expected[:-1]:
                        stub.symbol["attributes"]["declarationOnly"] = True
                    expected[-1].symbol["attributes"]["overloadImplementation"] = True
                    root.bindings[first.name] = [("symbol", expected[-1], True)]
                i = j + 1
            else:
                i = j

    def module(self, name):
        candidates = self.modules.get(name, [])
        if len(candidates) == 1:
            return Target("module", candidates[0])
        if not candidates and name in self.namespaces:
            return Target("namespace", name, True)
        return None

    def internal(self, name):
        top = name.split(".")[0]
        return top in self.modules or top in self.namespaces

    def from_modules(self, scope, level, mod):
        if not level:
            return [mod] if mod else []
        # Prefer the conventional src root for imports from src-layout projects.
        names = scope.file.names[-1:]
        result = []
        for name in names:
            pkg = name.split(".") if scope.file.package else name.split(".")[:-1]
            if len(pkg) < level:
                continue
            base = pkg[:len(pkg) - level + 1]
            if mod:
                base.extend(mod.split("."))
            if base:
                result.append(".".join(base))
        return result

    def lookup(self, scope, name, visited):
        if len(visited) >= 16:
            return None
        key = (scope, name)
        if key in visited:
            return None
        visited = visited | {key}
        if scope.dynamic:
            return None
        if name in scope.globals and scope is not scope.file.root:
            return self.lookup(scope.file.root, name, visited)
        if name in scope.nonlocals:
            parent = scope.parent
            while parent and (parent.kind == "class" or name not in parent.bindings):
                parent = parent.parent
            return self.lookup(parent, name, visited) if parent else None
        bindings = scope.bindings.get(name)
        if bindings is None:
            parent = scope.parent
            while parent and parent.kind == "class":
                parent = parent.parent
            return self.lookup(parent, name, visited) if parent else None
        if len(bindings) != 1:
            return None
        kind, value, uncertain = bindings[0]
        target = None
        if kind == "symbol":
            target = Target("symbol", value)
        elif kind == "receiver":
            target = Target("instance", value, True)
        elif kind == "module":
            target = self.module(value)
        elif kind == "from":
            level, mod, member = value
            choices = []
            for module in self.from_modules(scope, level, mod):
                m = self.module(module)
                sub = self.module(module + "." + member)
                candidate = self.member(m, member, visited) if m else sub
                if candidate:
                    choices.append(candidate)
            if len(choices) == 1:
                target = choices[0]
        elif kind == "alias":
            target = self.expr(value, scope, visited)
        elif kind == "instance":
            cls = self.expr(value.func, scope, visited)
            if cls and cls.kind == "symbol" and cls.value.kind == "class":
                target = Target("instance", cls.value, True)
        if target:
            return Target(target.kind, target.value, uncertain or target.inferred)
        return None

    def member(self, target, name, visited, seen=frozenset()):
        if target.kind == "namespace":
            return self.module(target.value + "." + name)
        if target.kind == "module":
            file = target.value
            result = None
            if name in file.root.bindings:
                result = self.lookup(file.root, name, visited)
                # A bound name that cannot be resolved is not a proven submodule.
                return result
            for module in file.names:
                sub = self.module(module + "." + name)
                if sub:
                    return Target(sub.kind, sub.value, True)
        if target.kind == "instance" or (target.kind == "symbol" and target.value.kind == "class"):
            cls = target.value
            if cls in seen or len(seen) >= 16:
                return None
            if name in cls.bindings:
                result = self.lookup(cls, name, visited)
                if result:
                    return Target(result.kind, result.value, True)
                return None
            if isinstance(cls.node, ast.ClassDef) and len(cls.node.bases) == 1 and cls.parent:
                base = self.expr(cls.node.bases[0], cls.parent, visited)
                if base and base.kind == "symbol" and base.value.kind == "class":
                    result = self.member(base, name, visited, seen | {cls})
                    if result:
                        return Target(result.kind, result.value, True)
        return None

    def expr(self, node, scope, visited=frozenset()):
        if isinstance(node, ast.Name):
            return self.lookup(scope, node.id, visited)
        if isinstance(node, ast.Lambda) and node in scope.file.scopes:
            return Target("symbol", scope.file.scopes[node], True)
        if isinstance(node, ast.Attribute):
            base = self.expr(node.value, scope, visited)
            if base:
                t = self.member(base, node.attr, visited)
                if t:
                    return Target(t.kind, t.value, t.inferred or base.inferred)
        return None

    def external(self, node, scope):
        while isinstance(node, ast.Attribute):
            node = node.value
        if not isinstance(node, ast.Name):
            return False
        while scope:
            if node.id in scope.bindings:
                bindings = scope.bindings[node.id]
                if len(bindings) == 1:
                    kind, value, _ = bindings[0]
                    if kind == "module":
                        return not self.internal(value)
                    if kind == "from":
                        level, mod, _ = value
                        return not level and bool(mod) and not self.internal(mod)
                return False
            scope = scope.parent
        return False

    def imported_api(self, node, scope):
        if isinstance(node, ast.Attribute):
            parent = self.imported_api(node.value, scope)
            return parent + "." + node.attr if parent else None
        if not isinstance(node, ast.Name):
            return None
        while scope:
            if scope.dynamic or node.id in scope.globals or node.id in scope.nonlocals:
                return None
            values = scope.bindings.get(node.id)
            if values is None:
                scope = scope.parent
                while scope and scope.kind == "class":
                    scope = scope.parent
                continue
            if len(values) != 1 or values[0][2]:
                return None
            kind, value, _ = values[0]
            if kind == "module" and not self.internal(value):
                return value
            if kind == "from":
                level, mod, member = value
                if not level and mod and not self.internal(mod):
                    return mod + "." + member
            return None
        return None

    def http_call(self, node, scope):
        file = scope.file
        if file.source["parseStatus"] != "parsed" or file.root.dynamic:
            return
        api = self.imported_api(node.func, scope)
        if not api or api not in HTTP_CLIENT_APIS:
            return
        if any(k.arg is None for k in node.keywords):
            return
        raw = node.args[0] if node.args else next((k.value for k in node.keywords if k.arg=="url"),None)
        if not isinstance(raw, ast.Constant) or not isinstance(raw.value, str) or len(raw.value)>1024 or any(c in "?#\\%" or ord(c)<=32 or ord(c)==127 for c in raw.value):
            return
        try:
            url = urlsplit(raw.value)
            if url.scheme not in ("http","https") or not url.hostname or url.username is not None or url.password is not None:
                return
            host = url.hostname
            if not re.fullmatch(r"[a-zA-Z0-9.-]+",host):
                return
            port = url.port
            origin = url.scheme + "://" + host.lower() + (":"+str(port) if port and port != (443 if url.scheme=="https" else 80) else "")
            path = url.path or "/"
            if not re.fullmatch(r"/[A-Za-z0-9_./~-]*",path) or "//" in path or any(s in (".","..") for s in path.split("/")):
                return
            file.http_count += 1
            if file.http_count > 1000:
                if file.http_count == 1001:
                    file.diagnostics.append({"severity":"warning","code":"HTTP_CLIENT_LIMIT","fileId":file.source["fileId"],
                        "message":"Python HTTP client candidate budget exceeded","recoverable":True})
                return
            method = api.rsplit(".",1)[1].upper()
            key = "http:py:"+digest(file.source["fileId"],origin,method,path)
            boundary = file.boundaries.setdefault(key,{"id":key,"kind":"http","label":method+" "+path,
                "contract":{"origin":origin,"method":method,"path":path},"reason":"Literal HTTP client URL; external destination not verified"})
            file.edge(node,scope.symbol,boundary,"http_candidate","external","A-17","Imported HTTP client and literal contract")
        except ValueError:
            return

    def imports(self, node, scope):
        file = scope.file
        if isinstance(node, ast.Import):
            names = [a.name for a in node.names]
            relative = False
        else:
            names = self.from_modules(scope, node.level, node.module)
            relative = bool(node.level)
            if not names:
                names = ["." * node.level + (node.module or "")]
        for name in names:
            target = self.module(name)
            if target and target.kind == "module":
                file.edge(node, scope.symbol, target.value.root.symbol, "imports", "resolved", "A-05", "Indexed Python module")
            else:
                external = not relative and not self.internal(name)
                boundary = file.boundary(name, "Import target outside index" if external else "Module not uniquely resolved", external)
                file.edge(node, scope.symbol, boundary, "imports", "external" if external else "unresolved", "A-13", "Python module import")

    def walk(self, node, scope):
        file = scope.file
        if isinstance(node, DEFINITIONS):
            for part in header(node, not scope.file.future_annotations):
                self.walk(part, scope)
            child = file.scopes[node]
            if isinstance(node, ast.ClassDef):
                for base in node.bases:
                    t = self.expr(base, scope)
                    if t and t.kind == "symbol" and t.value.kind == "class":
                        file.edge(base, child.symbol, t.value.symbol, "extends", "inferred" if t.inferred else "resolved", "A-06", "Explicit Python base class")
            body = [node.body] if isinstance(node, ast.Lambda) else node.body
            for part in body:
                self.walk(part, child)
            return
        if isinstance(node, COMPREHENSIONS):
            self.walk(node.generators[0].iter, scope)
            child = file.scopes[node]
            for i, gen in enumerate(node.generators):
                if i:
                    self.walk(gen.iter, child)
                self.walk(gen.target, child)
                for cond in gen.ifs:
                    self.walk(cond, child)
            for part in ([node.key, node.value] if isinstance(node, ast.DictComp) else [node.elt]):
                self.walk(part, child)
            return
        if isinstance(node, getattr(ast, "TypeAlias", ())):
            return
        if isinstance(node, ast.AnnAssign):
            self.walk(node.target, scope)
            if node.value is not None:
                self.walk(node.value, scope)
            if not file.future_annotations and scope.kind in ("module", "class"):
                self.walk(node.annotation, scope)
            return
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            self.imports(node, scope)
        if isinstance(node, ast.Call):
            self.http_call(node,scope)
            target = self.expr(node.func, scope)
            kind = "calls"
            if target and target.kind == "symbol":
                symbol = target.value.symbol
                if target.value.kind == "class":
                    kind = "constructs"
                    init = self.member(Target("instance", target.value, True), "__init__", frozenset())
                    symbol = init.value.symbol if init and init.kind == "symbol" else symbol
                    target.inferred = True
                state = "inferred" if target.inferred or file.source["parseStatus"] != "parsed" or target.value.file.source["parseStatus"] != "parsed" else "resolved"
                overloaded = target.value.symbol["attributes"].get("overloadImplementation", False)
                file.edge(node, scope.symbol, symbol, kind, state, "A-20" if overloaded else "A-05",
                          "Unique implementation following verified typing overload declarations" if overloaded else "Static binding; runtime dispatch not proven")
            else:
                external = self.external(node.func, scope)
                symbol = file.boundary(expression(node.func), "Imported outside index" if external else "No unique static callable", external)
                state = "external" if external else "unresolved"
                file.edge(node, scope.symbol, symbol, kind, state, "A-13", "No verified internal target")
            if getattr(node, "_codeflow_await", False):
                file.edge(node, scope.symbol, symbol, "awaits", state, "A-08", "Direct await expression")
            for arg in node.args:
                cb = self.expr(arg, scope)
                if cb and cb.kind == "symbol" and cb.value.kind == "function":
                    file.edge(arg, scope.symbol, cb.value.symbol, "callback_candidate", "inferred", "A-07", "Callable argument; invocation not proven")
        if isinstance(node, ast.Await) and isinstance(node.value, ast.Call):
            node.value._codeflow_await = True
        for part in ast.iter_child_nodes(node):
            self.walk(part, scope)



def analyze_frameworks(file, resolver):
    """Recognize framework bindings, not names alone. Never import project code."""
    if file.source["parseStatus"] != "parsed" or file.root.dynamic:
        return
    count = 0
    verbs = {"get", "post", "put", "patch", "delete", "head", "options"}
    def reserve():
        nonlocal count
        count += 1
        if count == 1001:
            file.diagnostics.append({"severity":"warning","code":"FRAMEWORK_LIMIT",
                "fileId":file.source["fileId"],"message":"Python framework candidate budget exceeded","recoverable":True})
        return count <= 1000

    def binding(name, scope):
        # Module-only framework factories and decorator bindings; do not guess in nested scopes.
        if scope is not file.root or scope.dynamic:
            return None
        values = scope.bindings.get(name, [])
        return values[0] if len(values) == 1 else None

    def imported(n, scope):
        if isinstance(n, ast.Attribute):
            parent = imported(n.value, scope)
            return parent + "." + n.attr if parent else None
        if not isinstance(n, ast.Name):
            return None
        b = binding(n.id, scope)
        if not b:
            return None
        kind, value, uncertain = b
        if uncertain:
            return None
        if kind == "module" and not resolver.internal(value):
            return value
        if kind == "from":
            level, mod, member = value
            if not level and mod and not resolver.internal(mod):
                return mod + "." + member
        return None

    direct_assignments = {s.value for s in file.tree.body if isinstance(s, (ast.Assign, ast.AnnAssign))}

    def receiver(n):
        if not isinstance(n, ast.Name):
            return None
        b = binding(n.id, file.root)
        if not b or b[0] != "instance" or not isinstance(b[1], ast.Call):
            return None
        # The binding collector marks assignments inferred; require actual top-level assignment.
        call = b[1]
        if call not in direct_assignments:
            return None
        return imported(call.func, file.root), call

    def literal(n):
        if isinstance(n, ast.Constant) and isinstance(n.value, str) and len(n.value) <= 512 and not any(ord(c)<32 or ord(c)==127 for c in n.value):
            return n.value
        return None

    def kw(call, name):
        return next((k.value for k in call.keywords if k.arg == name), None)

    def path_join(a,b):
        return ("/" + a.strip("/") if a.strip("/") else "") + b

    def emit(site, target, framework, entry_type, label, **attrs):
        if not reserve():
            return
        e = file.symbol(site, "entry", label, file.root.symbol, framework=framework, entryType=entry_type, **attrs)
        if target and target.kind == "symbol" and target.value.kind == "function" and target.value.file.source["parseStatus"] == "parsed":
            dest = target.value.symbol
            state = "inferred"
        else:
            dest = file.boundary("Unknown handler", "Framework handler not uniquely established")
            state = "unresolved"
        file.edge(site, e, dest, "handles", state, "A-07" if state == "inferred" else "A-13",
                  "Imported framework registration; runtime wiring not proven")
        file.edge(site, file.root.symbol, e, "registers", "inferred", "A-07", "Static framework declaration")
        return e

    def methods(call, default):
        n = kw(call, "methods")
        if any(k.arg is None for k in call.keywords):
            return []
        if n is None:
            return [default]
        if not isinstance(n, (ast.List, ast.Tuple, ast.Set)) or len(n.elts) > 20:
            return []
        values = [literal(x) for x in n.elts]
        if any(not x or x.lower() not in verbs for x in values):
            return []
        return list(dict.fromkeys(x.upper() for x in values))

    tasks = {}
    for stmt in file.tree.body:
        if not isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        scope = file.scopes[stmt]
        b = binding(stmt.name,file.root)
        if not b or b[0] != "symbol" or b[1] is not scope:
            continue
        target = Target("symbol", scope, True)
        for deco in stmt.decorator_list:
            call = deco if isinstance(deco, ast.Call) else None
            fn = call.func if call else deco
            direct = imported(fn, file.root)
            r = receiver(fn.value) if isinstance(fn, ast.Attribute) else None
            factory = r[0] if r else None
            method = fn.attr if isinstance(fn, ast.Attribute) else ""
            if direct == "celery.shared_task" or (factory == "celery.Celery" and method == "task"):
                explicit = literal(kw(call, "name")) if call else None
                name = explicit or stmt.name
                e = emit(deco,target,"celery","task","TASK "+name,taskName=name,explicitName=explicit is not None)
                if e:
                    tasks[scope.symbol["id"]] = e
                continue
            if not call or not call.args:
                continue
            path = literal(call.args[0])
            if path is None or not path.startswith("/") or any(k.arg is None for k in call.keywords):
                continue
            if factory in ("fastapi.FastAPI","fastapi.APIRouter") and method in verbs | {"api_route"}:
                prefix = literal(kw(r[1], "prefix")) if factory == "fastapi.APIRouter" else ""
                if factory == "fastapi.APIRouter" and ((kw(r[1],"prefix") is not None and prefix is None) or any(k.arg is None for k in r[1].keywords)):
                    continue
                path = path_join(prefix or "",path)
                framework, path_scope = "fastapi", "router-local" if factory.endswith("APIRouter") else "app-local"
                methods_ = methods(call,"GET") if method == "api_route" else [method.upper()]
            elif factory in ("flask.Flask","flask.Blueprint") and method in verbs | {"route"}:
                prefix = literal(kw(r[1],"url_prefix")) if factory == "flask.Blueprint" else ""
                if factory == "flask.Blueprint" and ((kw(r[1],"url_prefix") is not None and prefix is None) or any(k.arg is None for k in r[1].keywords)):
                    continue
                path = path_join(prefix or "",path)
                framework, path_scope = "flask", "blueprint-local" if factory.endswith("Blueprint") else "app-local"
                methods_ = methods(call,"GET") if method == "route" else [method.upper()]
            else:
                continue
            for verb in methods_:
                emit(deco,target,framework,"http",verb+" "+path,method=verb,path=path,pathScope=path_scope)

    # urlpatterns must be a unique, top-level list/tuple assignment. Include/CBV are not guessed.
    for stmt in file.tree.body:
        if not isinstance(stmt, ast.Assign) or len(stmt.targets)!=1 or not isinstance(stmt.targets[0],ast.Name) or stmt.targets[0].id!="urlpatterns":
            continue
        if not binding("urlpatterns",file.root) or not isinstance(stmt.value,(ast.List,ast.Tuple)):
            continue
        for call in stmt.value.elts:
            if not isinstance(call,ast.Call) or len(call.args)<2 or imported(call.func,file.root)!="django.urls.path":
                continue
            path=literal(call.args[0])
            if path is None:
                continue
            path="/" + path.lstrip("/")
            emit(call,resolver.expr(call.args[1],file.root),"django","http","ANY "+path,method="ANY",path=path,pathScope="urlconf-local")

    # Tasks declared in this file; no guessed broker or queue, no normal call edge added.
    for scope in file.scopes.values():
        if scope.kind not in ("module","function"):
            continue
        body = scope.node.body if not isinstance(scope.node,ast.Lambda) else [scope.node.body]
        stack = list(reversed(body))
        while stack and count<=1000:
            node=stack.pop()
            if isinstance(node,DEFINITIONS) or isinstance(node,COMPREHENSIONS):
                continue
            if isinstance(node,ast.Call) and isinstance(node.func,ast.Attribute) and node.func.attr in ("delay","apply_async"):
                t=resolver.expr(node.func.value,scope)
                e=tasks.get(t.value.symbol["id"]) if t and t.kind=="symbol" else None
                if e and reserve():
                    file.edge(node,scope.symbol,e,"emits","inferred","A-08","Celery task dispatch candidate; broker and execution unverified")
            stack.extend(reversed(list(ast.iter_child_nodes(node))))


def build_cfg(file, scope):
    """Local control graph, with separate finally continuations."""
    owner = scope.symbol
    nodes, edges = [], []
    incomplete = False

    def node(kind, label, source=None):
        if len(nodes) >= 2000:
            raise ValueError("CFG_LIMIT")
        key = "cfg:py:" + digest(owner["id"], len(nodes))
        nodes.append({"id": key, "ownerSymbolId": owner["id"], "kind": kind,
                      "span": file.span(source) if source is not None else None, "label": label})
        return key

    def edge(a, b, kind, source, inferred=False):
        if len(edges) >= 8000:
            raise ValueError("CFG_LIMIT")
        edges.append({"id": "cfg-edge:py:" + digest(owner["id"], len(edges)),
                      "fromId": a, "toId": b, "kind": kind,
                      "resolution": "inferred" if inferred else "resolved", "attributes": {},
                      "evidence": [{"fileId": file.source["fileId"], "sourceHash": file.source["contentHash"],
                                    "span": file.span(source), "ruleId": "A-16", "adapterVersion": "py-cfg-0.1",
                                    "rationale": "Possible control transfer" if inferred else "Syntactic control transfer"}]})

    entry, exit_, error = node("entry", "Entry"), node("exit", "Normal exit"), node("exit", "Exceptional exit")

    def atomic(n, next_, d, kind="statement", label=None, may_throw=True):
        key = node(kind, label or type(n).__name__, n)
        edge(key, next_, "control_next", n)
        if may_throw:
            edge(key, d["err"], "control_exception", n, True)
        return key

    def condition(n, yes, no, d):
        nonlocal incomplete
        if isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.Not):
            return condition(n.operand, no, yes, d)
        if isinstance(n, ast.BoolOp):
            start = condition(n.values[-1], yes, no, d)
            for val in reversed(n.values[:-1]):
                start = condition(val, start if isinstance(n.op, ast.And) else yes,
                                  no if isinstance(n.op, ast.And) else start, d)
            return start
        if isinstance(n, ast.IfExp):
            return condition(n.test, condition(n.body, yes, no, d), condition(n.orelse, yes, no, d), d)
        if any(isinstance(x, (ast.BoolOp, ast.IfExp, ast.Yield, ast.YieldFrom, *COMPREHENSIONS))
               for x in ast.walk(n)):
            incomplete = True
        key = node("branch", "Condition", n)
        edge(key, yes, "control_true", n)
        edge(key, no, "control_false", n)
        edge(key, d["err"], "control_exception", n, True)
        return key

    def expr(n, next_, d):
        nonlocal incomplete
        if isinstance(n, ast.IfExp):
            return condition(n.test, expr(n.body, next_, d), expr(n.orelse, next_, d), d)
        if isinstance(n, ast.BoolOp):
            start = expr(n.values[-1], next_, d)
            for val in reversed(n.values[:-1]):
                start = condition(val, start if isinstance(n.op, ast.And) else next_,
                                  next_ if isinstance(n.op, ast.And) else start, d)
            return start
        if any(isinstance(x, (ast.BoolOp, ast.IfExp, ast.Yield, ast.YieldFrom, *COMPREHENSIONS))
               for x in ast.walk(n)):
            incomplete = True
        call = isinstance(n, (ast.Call, ast.Await))
        return atomic(n, next_, d, "call" if call else "statement", "Evaluate call / await" if call else "Evaluate expression")

    def sequence(stmts, next_, d):
        for n in reversed(stmts):
            next_ = stmt(n, next_, d)
        return next_

    def unsupported(n, next_, d):
        nonlocal incomplete
        incomplete = True
        key = node("unsupported", "Unsupported: " + type(n).__name__, n)
        for target in dict.fromkeys([next_, *d.values()]):
            edge(key, target, "control_exception" if target == d["err"] else "control_next", n, True)
        return key

    def stmt(n, next_, d):
        if isinstance(n, ast.If):
            return condition(n.test, sequence(n.body, next_, d), sequence(n.orelse, next_, d), d)
        if isinstance(n, ast.Return):
            key = node("return", "Return", n)
            edge(key, d["ret"], "control_next", n)
            return expr(n.value, key, d) if n.value is not None else key
        if isinstance(n, ast.Raise):
            key = node("throw", "Raise", n)
            edge(key, d["err"], "control_exception", n)
            start = expr(n.cause, key, d) if n.cause is not None else key
            return expr(n.exc, start, d) if n.exc is not None else start
        if isinstance(n, (ast.Break, ast.Continue)):
            dest = d.get("brk" if isinstance(n, ast.Break) else "cont")
            return atomic(n, dest, d, label=type(n).__name__, may_throw=False) if dest else unsupported(n, next_, d)
        if isinstance(n, (ast.While, ast.For, ast.AsyncFor)):
            loop = node("loop", "Loop head", n)
            inner = dict(d, brk=next_, cont=loop)
            exhausted = sequence(n.orelse, next_, d)
            body = sequence(n.body, loop, inner)
            if isinstance(n, ast.While):
                edge(loop, condition(n.test, body, exhausted, d), "control_next", n)
                return loop
            bind = atomic(n.target, body, d, label="Bind iteration target")
            edge(loop, bind, "control_true", n)
            edge(loop, exhausted, "control_false", n)
            edge(loop, d["err"], "control_exception", n, True)
            return expr(n.iter, loop, d)
        if isinstance(n, ast.Try):
            cache = {}
            def fin(target):
                if not n.finalbody:
                    return target
                if target not in cache:
                    cache[target] = sequence(n.finalbody, target, d)
                return cache[target]
            after = fin(next_)
            inner = {k: fin(v) for k, v in d.items()}
            handler = inner["err"]
            for h in reversed(n.handlers):
                start = sequence(h.body, after, inner)
                if h.type is None:
                    handler = start
                else:
                    key = node("branch", "Exception matches", h.type)
                    edge(key, start, "control_true", h.type, True)
                    edge(key, handler, "control_false", h.type, True)
                    edge(key, inner["err"], "control_exception", h.type, True)
                    handler = key
            normal = sequence(n.orelse, after, inner)
            return sequence(n.body, normal, dict(inner, err=handler))
        if isinstance(n, ast.Match):
            select = next_
            for case in reversed(n.cases):
                body = sequence(case.body, next_, d)
                matched = condition(case.guard, body, select, d) if case.guard is not None else body
                key = node("branch", "Pattern matches", case.pattern)
                edge(key, matched, "control_true", case.pattern, True)
                if not (isinstance(case.pattern, ast.MatchAs) and case.pattern.pattern is None):
                    edge(key, select, "control_false", case.pattern, True)
                edge(key, d["err"], "control_exception", case.pattern, True)
                select = key
            return expr(n.subject, select, d)
        if isinstance(n, ast.Expr):
            return expr(n.value, next_, d)
        if isinstance(n, (ast.Assign, ast.AnnAssign)):
            binding = atomic(n, next_, d, label="Bind target")
            return expr(n.value, binding, d) if n.value is not None else binding
        if isinstance(n, (ast.Pass, ast.Global, ast.Nonlocal)):
            return next_
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Import, ast.ImportFrom,
                          ast.AugAssign, ast.Delete, ast.Assert)):
            if isinstance(n, ast.Assert):
                failure = node("throw", "Assertion failure", n)
                edge(failure, d["err"], "control_exception", n)
                fail_start = expr(n.msg, failure, d) if n.msg is not None else failure
                # Assertions may be disabled by runtime optimization.
                key = node("branch", "Assertion enabled", n)
                edge(key, condition(n.test, next_, fail_start, d), "control_true", n, True)
                edge(key, next_, "control_false", n, True)
                return key
            return atomic(n, next_, d)
        return unsupported(n, next_, d)

    dest = {"ret": exit_, "err": error}
    body = scope.node.body
    start = expr(body, exit_, dest) if isinstance(scope.node, ast.Lambda) else sequence(body, exit_, dest)
    edge(entry, start, "control_next", scope.node)
    return nodes, edges, incomplete


def analyze(inputs):
    sources, files, diagnostics = [], [], []
    total_nodes = 0
    for item in inputs:
        source = dict(item["source"])
        sources.append(source)
        text = item.get("text")
        if text is None:
            source["parseStatus"] = "failed"
            continue
        try:
            tree = ast.parse(text, filename=source["relativePath"], type_comments=True)
            count = sum(1 for _ in ast.walk(tree))
            if count > MAX_FILE_NODES or total_nodes + count > MAX_NODES:
                source["parseStatus"] = "skipped"
                diagnostics.append({"severity": "warning", "code": "PY_AST_LIMIT", "fileId": source["fileId"],
                                    "message": "Python AST node budget exceeded", "recoverable": True})
                continue
            total_nodes += count
            # Validates Python scope syntax without importing or compiling target modules to executable code.
            symtable.symtable(text, source["relativePath"], "exec")
            names, package = module_names(source["relativePath"])
            file = File(source, text, tree, names, package)
            build(file)
            source["parseStatus"] = "partial" if file.diagnostics else "parsed"
            diagnostics.extend(file.diagnostics)
            files.append(file)
        except (SyntaxError, ValueError, RecursionError, UnicodeError):
            source["parseStatus"] = "failed"
            diagnostics.append({"severity": "warning", "code": "PY_PARSE_FAILED", "fileId": source["fileId"],
                                "message": "Python syntax, encoding or nesting unsupported", "recoverable": True})
    resolver = Resolver(files)
    for file in files:
        resolver.normalize_overloads(file)
    for file in files:
        before = len(file.edges)
        before_diag = len(file.diagnostics)
        try:
            for stmt in file.tree.body:
                resolver.walk(stmt, file.root)
            diagnostics.extend(file.diagnostics[before_diag:])
        except (ValueError, RecursionError, UnicodeError):
            file.edges = file.edges[:before]
            file.boundaries.clear()
            file.source["parseStatus"] = "partial"
            diagnostics.append({"severity": "warning", "code": "PY_RESOLUTION_PARTIAL",
                                "fileId": file.source["fileId"], "message": "Python resolution incomplete; declaration facts retained", "recoverable": True})
    for file in files:
        before = (len(file.symbols), len(file.edges), dict(file.boundaries), len(file.diagnostics))
        try:
            analyze_frameworks(file, resolver)
            diagnostics.extend(file.diagnostics[before[3]:])
        except (ValueError, RecursionError, UnicodeError):
            file.symbols = file.symbols[:before[0]]
            file.edges = file.edges[:before[1]]
            file.boundaries = before[2]
            diagnostics.append({"severity":"warning","code":"FRAMEWORK_PARTIAL","fileId":file.source["fileId"],
                                "message":"Python framework facts unavailable","recoverable":True})
    controls, control_edges = [], []
    for file in files:
        for scope in file.scopes.values():
            if not isinstance(scope.node, FUNCTIONS):
                continue
            if file.source["parseStatus"] != "parsed" or scope.symbol["attributes"].get("declarationOnly"):
                scope.symbol["attributes"]["cfgStatus"] = "unavailable"
                continue
            try:
                nodes, edges_, partial = build_cfg(file, scope)
                if len(controls) + len(nodes) > 100000:
                    raise ValueError("CFG_LIMIT")
                controls.extend(nodes)
                control_edges.extend(edges_)
                scope.symbol["attributes"]["cfgStatus"] = "partial" if partial else "complete"
            except (ValueError, RecursionError, UnicodeError):
                scope.symbol["attributes"]["cfgStatus"] = "unavailable"
                if not any(d["code"] == "CFG_LIMIT" and d.get("fileId") == file.source["fileId"] for d in diagnostics):
                    diagnostics.append({"severity":"warning","code":"CFG_LIMIT","fileId":file.source["fileId"],
                                        "message":"Control graph unavailable: complexity budget or unsupported AST","recoverable":True})
    # Deduplicate edges emitted by structurally equivalent declarations at the same source site.
    edges = {e["id"]: e for f in files for e in f.edges}
    return {"sources": sources, "symbols": [s for f in files for s in f.symbols],
            "boundaries": [b for f in files for b in f.boundaries.values()],
            "controls": controls, "edges": list(edges.values()) + control_edges, "diagnostics": diagnostics}


def isolated_reuse(inputs, requested, connected=False):
    """Conservative partition: keep importers and every related top namespace.

    With unchanged module inventory, close over import and namespace components.
    Otherwise retain only import-free files outside referenced namespaces.
    A failed parse or global AST budget forces ordinary full analysis.
    """
    if not requested or len(inputs) > 50000:
        return []
    requested = set(requested)
    rows, referenced = [], set()
    total = 0
    try:
        for item in inputs:
            source = item["source"]
            text = item.get("text")
            if text is None:
                return []
            tree = ast.parse(text, filename=source["relativePath"], type_comments=True)
            count = 0
            imports = []
            for node in ast.walk(tree):
                count += 1
                if count > MAX_FILE_NODES or total + count > MAX_NODES:
                    return []
                if isinstance(node, (ast.Import, ast.ImportFrom)):
                    imports.append(node)
            total += count
            names, _ = module_names(source["relativePath"])
            tops = {name.split(".")[0] for name in names}
            targets = set()
            for node in imports:
                if isinstance(node, ast.Import):
                    targets.update(alias.name.split(".")[0] for alias in node.names)
                elif node.module:
                    targets.add(node.module.split(".")[0])
                # Relative imports stay in the importer's top namespace.
            if imports:
                referenced.update(tops | targets)
            rows.append((source["fileId"], tops, bool(imports), targets))
    except (SyntaxError, ValueError, RecursionError, UnicodeError):
        return []
    if not connected:
        return [file_id for file_id, tops, imports, _ in rows
                if file_id in requested and tops and not imports and tops.isdisjoint(referenced)]

    # Namespace-level union-find, not just previously resolved graph edges:
    # unresolved imports, duplicate modules, relative imports and src aliases
    # must invalidate together. External import names also join conservatively.
    parents = {}

    def root(key):
        parents.setdefault(key, key)
        while parents[key] != key:
            parents[key] = parents[parents[key]]
            key = parents[key]
        return key

    for file_id, tops, _, targets in rows:
        file_key = ("file", file_id)
        for name in tops | targets:
            parents[root(("namespace", name))] = root(file_key)
        root(file_key)

    # Unnameable paths stay fresh, as do their transitive import cohorts.
    dirty = {root(("file", file_id)) for file_id, tops, _, _ in rows
             if file_id not in requested or not tops}
    return [file_id for file_id, _, _, _ in rows
            if root(("file", file_id)) not in dirty]


def main():
    # Unix address-space guard; Windows remains bounded by parent timeout and protocol quotas.
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (1536 * 1024 * 1024, 1536 * 1024 * 1024))
    except (ImportError, OSError, ValueError):
        pass
    raw = sys.stdin.buffer.read(MAX_INPUT + 1)
    if len(raw) > MAX_INPUT:
        raise ValueError("input limit")
    req = json.loads(raw)
    if req.get("protocolVersion") != 1 or not isinstance(req.get("files"), list):
        raise ValueError("protocol")
    requested = req.get("reuseFiles", [])
    if not isinstance(requested, list) or len(requested) > 50000 or any(not isinstance(x, str) for x in requested):
        raise ValueError("reuse protocol")
    connected = req.get("reuseConnected", False)
    if not isinstance(connected, bool):
        raise ValueError("reuse protocol")
    reuse = isolated_reuse(req["files"], requested, connected)
    # Avoid a second parser pass on ordinary requests.
    omitted = set(reuse)
    result = {"protocolVersion": 1, "facts": analyze([item for item in req["files"] if item["source"]["fileId"] not in omitted]),
              "reusedFiles": reuse}
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=True, separators=(",", ":")).encode("utf-8"))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.stderr.write("Python static analyzer worker failed\n")
        sys.exit(1)
