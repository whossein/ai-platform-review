const MAX_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 500;

export function eligiblePath(path: string): boolean {
  return !!path && !path.startsWith("/") && !path.includes("\\") &&
    !/[\x00-\x1f]/.test(path) && !path.split("/").some(p =>
      !p || p === "." || p === ".." || ["node_modules", ".git", "dist", "build", ".next", ".env"].includes(p) || p.startsWith(".env.")) &&
    /\.(?:[cm]?[jt]sx?|py|java|go|rs|rb|php|cs|c|cpp|h|hpp|swift|kt|vue|svelte|css|scss|html|sql|sh|ya?ml|json|toml|md)$/i.test(path);
}

export function filesToDiff(files: readonly { path: string; text: string }[]): string {
  let size = 0;
  const chunks: string[] = [];
  for (const { path, text } of files) {
    if (!eligiblePath(path) || text.includes("\0")) continue;
    size += new TextEncoder().encode(text).length;
    if (size > MAX_BYTES || chunks.length >= MAX_FILES) throw new Error("Source exceeds the 2 MB or 500 file limit.");
    if (!text) continue;
    const lines = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
    chunks.push(`diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(l => "+" + l).join("\n")}\n`);
  }
  if (!chunks.length) throw new Error("No supported source files found.");
  return chunks.join("");
}

export async function directoryDiff(files: readonly File[]): Promise<string> {
  const selected = files.map(file => ({ file, path: (file.webkitRelativePath || file.name).split("/").slice(file.webkitRelativePath ? 1 : 0).join("/") }))
    .filter(({path}) => eligiblePath(path));
  if (selected.length > MAX_FILES || selected.reduce((n, {file}) => n + file.size, 0) > MAX_BYTES)
    throw new Error("Source exceeds the 2 MB or 500 file limit.");
  return filesToDiff(await Promise.all(selected.map(async ({file, path}) => ({path, text: await file.text()}))));
}

// Read ZIP central directory entries without extracting to disk. Bound both
// declared sizes and actual decompressed output.
export async function zipDiff(file: File): Promise<string> {
  if (file.size > 20 * 1024 * 1024) throw new Error("ZIP exceeds the 20 MB limit.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) { end = i; break; }
  }
  if (end < 0) throw new Error("Invalid ZIP archive.");
  const count = view.getUint16(end + 10, true);
  if (count > 5000 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw new Error("Unsupported ZIP archive.");
  let pos = view.getUint32(end + 16, true);
  let total = 0;
  const files: {path: string; text: string}[] = [];
  for (let n = 0; n < count; n++) {
    if (pos + 46 > end || view.getUint32(pos, true) !== 0x02014b50) throw new Error("Invalid ZIP directory.");
    const flags = view.getUint16(pos + 8, true), method = view.getUint16(pos + 10, true);
    const packed = view.getUint32(pos + 20, true), size = view.getUint32(pos + 24, true);
    const nameLength = view.getUint16(pos + 28, true), extra = view.getUint16(pos + 30, true), comment = view.getUint16(pos + 32, true);
    const offset = view.getUint32(pos + 42, true);
    if (pos + 46 + nameLength + extra + comment > end) throw new Error("Invalid ZIP entry.");
    const path = new TextDecoder().decode(bytes.slice(pos + 46, pos + 46 + nameLength));
    pos += 46 + nameLength + extra + comment;
    if (!eligiblePath(path)) continue;
    if ((flags & 1) || ![0, 8].includes(method)) throw new Error("Unsupported ZIP compression or encryption.");
    total += size;
    if (total > MAX_BYTES || files.length >= MAX_FILES) throw new Error("Source exceeds the 2 MB or 500 file limit.");
    if (offset + 30 > bytes.length || view.getUint32(offset, true) !== 0x04034b50) throw new Error("Invalid ZIP entry.");
    const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    if (start + packed > bytes.length) throw new Error("Invalid ZIP entry.");
    const data = bytes.slice(start, start + packed);
    let output: Uint8Array;
    if (method === 0) output = data;
    else {
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const parts: Uint8Array[] = [];
      let length = 0;
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        length += next.value.length;
        if (length > size) { await reader.cancel(); throw new Error("Invalid ZIP size."); }
        parts.push(next.value);
      }
      output = new Uint8Array(length);
      let at = 0;
      for (const part of parts) { output.set(part, at); at += part.length; }
    }
    if (output.length !== size) throw new Error("Invalid ZIP size.");
    files.push({path, text: new TextDecoder().decode(output)});
  }
  return filesToDiff(files);
}
