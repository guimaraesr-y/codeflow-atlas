import { save } from "./repository.js";
export function createOrder(id: string): string {
  if (!id) throw new Error("id required");
  return save(id);
}
