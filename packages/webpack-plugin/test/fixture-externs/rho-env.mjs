// The host side of math.rho's extern declaration, resolved relative to the
// .rho file because the generated import rides the generated module.
const env = {
  env: {
    scale: (n) => n * 10,
  },
};
export default env;
