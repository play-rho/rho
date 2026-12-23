import { liveObjects, main, setWrite } from "./app.rho";

// Program output lands on stdout by default; this app pins it to a buffer
// before the first main() call — instantiation itself is silent.
let printed = "";
setWrite((text) => {
  printed += text;
});

const status = await main();

export const results = {
  printed,
  status,
  leaks: await liveObjects(),
};

// The app exposes the module's surface, as a host handing the boundary to
// its own consumers would — a vite build keeps an entry chunk's unused
// imports out of the bundle, so the re-export is what pins them in.
export { main, liveObjects, setWrite };
