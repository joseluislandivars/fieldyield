declare module "@cornerstonejs/codec-openjpeg/decodewasmjs" {
  type OpenJpegDecoder = {
    getEncodedBuffer(size: number): Uint8Array;
    decode(): void;
    getFrameInfo(): {
      width: number;
      height: number;
      bitsPerSample: number;
      componentCount: number;
      isSigned: boolean;
    };
    getDecodedBuffer(): Uint8Array;
    delete(): void;
  };

  type OpenJpegFactory = (options?: {
    print?: (line: string) => void;
    printErr?: (line: string) => void;
  }) => Promise<{ J2KDecoder: new () => OpenJpegDecoder }>;

  const createOpenJpeg: OpenJpegFactory;
  export default createOpenJpeg;
}
