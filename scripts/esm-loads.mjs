/** Whether an ESM file pulls in another module: import, re-export or import(). */
export const loadsModule = (text) =>
  // Minified output puts statements after `;`, `}` or a kept licence comment.
  /(?:^|[;}]|\*\/)\s*(?:import[\s{"'*]|export\s*[*{][^;'"]*?\bfrom\s*["'])|\bimport\s*\(/m.test(text)
