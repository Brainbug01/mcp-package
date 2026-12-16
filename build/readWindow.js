"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readWindow = readWindow;
/** Shared byte-window implementation for adapter files and serialized objects. */
function readWindow(buffer, asText, offset, length) {
    const size = buffer.length;
    let start = Math.min(Math.max(0, Math.floor(offset)), size);
    let end = Math.min(start + Math.max(1, Math.floor(length)), size);
    if (asText) {
        // Never split a multibyte UTF-8 sequence: continuation bytes are 0b10xxxxxx.
        const isContinuation = (i) => (buffer[i] & 0xc0) === 0x80;
        while (start < end && isContinuation(start)) {
            start++;
        }
        while (end > start && end < size && isContinuation(end)) {
            end--;
        }
        if (end === start && start < size) {
            // Return at least one whole character to guarantee progress.
            end = start + 1;
            while (end < size && isContinuation(end)) {
                end++;
            }
        }
    }
    const chunk = buffer.subarray(start, end);
    const truncated = end < size;
    return {
        encoding: asText ? 'utf8' : 'base64',
        content: chunk.toString(asText ? 'utf8' : 'base64'),
        size,
        offset: start,
        length: chunk.length,
        truncated,
        ...(truncated ? { nextOffset: end } : {}),
    };
}
//# sourceMappingURL=readWindow.js.map