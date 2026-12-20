import { twice } from "./math.rho";

if (twice(21) !== 420) throw new Error(`twice(21) was ${twice(21)}, expected 420`);
console.log("twice:", twice(21));
