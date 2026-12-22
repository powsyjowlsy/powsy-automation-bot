// A 2D context that only records what it is asked to do. jsdom and node have none.

export interface FillCall {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly colour: string;
  readonly blur: number;
}

export class FakeContext {
  fillStyle = "";
  shadowColor = "";
  shadowBlur = 0;
  imageSmoothingEnabled = true;
  readonly fills: FillCall[] = [];
  readonly images: { readonly source: unknown; readonly args: readonly number[]; readonly smoothing: boolean }[] = [];
  clears = 0;

  fillRect(x: number, y: number, w: number, h: number): void {
    this.fills.push({ x, y, w, h, colour: this.fillStyle, blur: this.shadowBlur });
  }
  clearRect(): void {
    this.clears += 1;
  }
  drawImage(source: unknown, ...args: number[]): void {
    this.images.push({ source, args, smoothing: this.imageSmoothingEnabled });
  }
  fillText(): never {
    throw new Error("the canvas draws no text");
  }
  strokeText(): never {
    throw new Error("the canvas draws no text");
  }
  measureText(): never {
    throw new Error("the canvas draws no text");
  }

  /** The colour last painted over a pixel. */
  colourAt(x: number, y: number): string | undefined {
    return this.fills.findLast((f) => x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.h)?.colour;
  }
}

export class FakeCanvas {
  readonly context = new FakeContext();
  sizeSets = 0;
  #width = 300;
  #height = 150;

  constructor(private readonly supported = true) {}

  get width(): number {
    return this.#width;
  }
  set width(value: number) {
    this.#width = value;
    this.sizeSets += 1;
    this.context.imageSmoothingEnabled = true;
  }
  get height(): number {
    return this.#height;
  }
  set height(value: number) {
    this.#height = value;
    this.sizeSets += 1;
    this.context.imageSmoothingEnabled = true;
  }
  getContext(): FakeContext | null {
    return this.supported ? this.context : null;
  }
  asElement(): HTMLCanvasElement {
    return this as unknown as HTMLCanvasElement;
  }
}
