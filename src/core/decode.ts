/** Tekst pliku: UTF-8, a gdy się nie da – windows-1250 (eksporty banków). */
export async function decodeText(file: File) {
  const buf = new Uint8Array(await file.arrayBuffer())
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { return new TextDecoder('windows-1250').decode(buf) }
}
