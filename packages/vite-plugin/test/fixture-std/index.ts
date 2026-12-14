import { liveObjects, main, setWrite } from "./app.rho";

// Program output lands on stdout by default; this app pins it to a buffer
// before the first main() call — instantiation itself is silent.
let printed = "";
setWrite((text) => {
  printed += text;
});

const status = main();

export const results = {
  printed,
  status,
  leaks: liveObjects(),
};
