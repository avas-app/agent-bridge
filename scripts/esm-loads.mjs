/** Whether an ESM file pulls in another module: import, re-export or import(). */
export const loadsModule = (text) =>
  /^\s*import[\s{"']|^\s*export\s*[*{][^;'"]*?\bfrom\s*["']|\bimport\s*\(/m.test(text)
