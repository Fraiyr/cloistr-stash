/**
 * The address an image, video or sound is shown from. An SVG (any XML type) is
 * a document, not only a picture, so it gets a data: address, which browsers
 * show inside the page but do not open as a page of this site. Everything else
 * gets a blob: address; the caller revokes it (harmless for data:).
 */
export function previewUrl(data: Uint8Array, mimeType: string): string {
  if (/xml|html/i.test(mimeType)) {
    let bin = ''
    for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000))
    return `data:${/svg/i.test(mimeType) ? 'image/svg+xml' : 'application/octet-stream'};base64,${btoa(bin)}`
  }
  return URL.createObjectURL(new Blob([new Uint8Array(data)], { type: mimeType }))
}
