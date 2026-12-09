import { server } from "./v1.js";
import { v2 } from "./v2.js";

// One default export serves both plugin APIs: V2 reads id and setup, V1 reads server.
// Named exports are avoided on purpose, since older loaders call every exported function as a plugin.
export default { ...v2, server };
