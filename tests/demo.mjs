import { serve } from "./local.mjs";
const demo = await serve(4173);
console.log(demo.url, "/admin • local demo only", demo.credentials);
