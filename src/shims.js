// Shims mínimos: @meshtastic/core trae tslog en su versión Node.
// En el navegador basta con que estas importaciones existan.
export const hostname = undefined;
export const normalize = (p) => p;
export const formatWithOptions = (_o, ...args) => args.map(String).join(" ");
export const types = {};
export default {};
