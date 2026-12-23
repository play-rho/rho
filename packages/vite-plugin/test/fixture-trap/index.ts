// The trapping app the browser sourcemap leg drives: the export runs only
// when the page asks (the debugger's breakpoint must bind before the trap
// fires), and the caught error's identity — its class, message and the
// stack the release glue rethrew — lands on <html> for the test to read.
import { go } from "./app.rho";

(window as unknown as Record<string, unknown>)["__rhoRunTrap"] = async () => {
  try {
    await go();
    return "no-trap";
  } catch (err) {
    const error = err as Error;
    document.documentElement.dataset.trap = JSON.stringify({
      name: error.name,
      message: error.message,
      stack: error.stack ?? "",
    });
    return "trapped";
  }
};
