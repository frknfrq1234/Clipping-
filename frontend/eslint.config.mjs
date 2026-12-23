import next from "eslint-config-next/core-web-vitals";
import ts from "eslint-config-next/typescript";

const config = [
  { ignores: [".next/**", "out/**", "public/**", "node_modules/**", "next-env.d.ts"] },
  ...next,
  ...ts,
  // Thumbnails come from the authenticated API, which the image optimiser can't reach.
  { rules: { "@next/next/no-img-element": "off" } },
];
export default config;
