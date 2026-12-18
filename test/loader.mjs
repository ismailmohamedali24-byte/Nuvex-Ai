// Lets Node resolve extensionless relative imports to .ts (Vercel's Edge bundler needs them extensionless).
import { register } from "node:module";
register("./hooks.mjs", import.meta.url);
