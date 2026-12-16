/** Shared byte-window implementation for adapter files and serialized objects. */
export declare function readWindow(buffer: Buffer, asText: boolean, offset: number, length: number): {
    encoding: 'utf8' | 'base64';
    content: string;
    size: number;
    offset: number;
    length: number;
    truncated: boolean;
    nextOffset?: number;
};
