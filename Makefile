# Build tools are development prerequisites, never destination prerequisites.
PNPM ?= pnpm
ifeq ($(OS),Windows_NT)
PYTHON ?= python
else
PYTHON ?= python3
endif
POWERSHELL ?= powershell.exe
OUT ?= dist/release
INNO_COMPILER ?= C:/Program Files (x86)/Inno Setup 6/ISCC.exe
LINUX_INPUTS ?=

.PHONY: help build test build-windows build-linux package-linux winget-manifest
help:
	@echo "make build          - compile the development tree"
	@echo "make test           - run quality checks"
	@echo "make build-windows  - Windows setup and portable ZIPs"
	@echo "make build-linux    - Linux DEBs, tarballs and AppImage"
	@echo "make winget-manifest - generate local manifest (approved metadata and URL required)"
	@echo "OUT=...             - new output directory"
	@echo "INNO_COMPILER=...   - path to ISCC.exe (Windows)"
	@echo "LINUX_INPUTS=...    - optional directory of verified build inputs"

build:
	$(PNPM) build

test:
	$(PNPM) check

build-windows:
	$(POWERSHELL) -NoProfile -File scripts/build-windows.ps1 -Output "$(OUT)/windows" -InnoCompiler "$(INNO_COMPILER)"

build-linux:
	$(PYTHON) scripts/build-linux.py --output "$(OUT)/linux" $(if $(LINUX_INPUTS),--inputs "$(LINUX_INPUTS)",)

# Backwards-compatible spelling; build-linux already includes packaging.
package-linux: build-linux

winget-manifest:
	$(PYTHON) scripts/winget-manifest.py --installer "$(INSTALLER)" --url "$(INSTALLER_URL)" --identifier "$(WINGET_ID)" --publisher "$(PUBLISHER)" --license "$(LICENSE)" --output "$(WINGET_OUTPUT)"
