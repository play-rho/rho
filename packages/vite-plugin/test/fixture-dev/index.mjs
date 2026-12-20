import { overflow, leak } from "./src/app.rho";

export function boom() {
  return overflow(1);
}

export function strand() {
  return leak(3);
}
