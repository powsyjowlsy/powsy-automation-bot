/*
 * Every font the app knows. Five come with it; the others are downloaded when the user
 * asks for them. A font file is only used when its SHA-256 matches the one here.
 */

export interface FontEntry {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  /** The family name inside the file, which is how FFmpeg finds the font. */
  readonly family: string;
  /** False for fonts that come in one weight. Asking for bold would make FFmpeg fake it. */
  readonly bold: boolean;
  readonly bytes: number;
  readonly sha256: string;
  /** In the app's `licences` folder. */
  readonly licence: string;
  /** Folder in the google/fonts repository. Null: the font comes with the app. */
  readonly folder: string | null;
}

export const DEFAULT_FONT_ID = "montserrat";

export const FONTS: readonly FontEntry[] = [
  { id: "montserrat", name: "Montserrat", file: "Montserrat-Bold.ttf", family: "Montserrat", bold: true, bytes: 454_864, sha256: "bc6e854971cea46b463be6f9eef4d9cd52f51cfc1fc0dd90c9d3e6483dc0ec61", licence: "Montserrat-OFL.txt", folder: null },
  { id: "poppins", name: "Poppins", file: "Poppins-Bold.ttf", family: "Poppins", bold: true, bytes: 155_996, sha256: "983676516167748b74de6f4771fb384c664fd913acb8b471122ecacf5da5ea6c", licence: "Poppins-OFL.txt", folder: null },
  { id: "anton", name: "Anton", file: "Anton-Regular.ttf", family: "Anton", bold: false, bytes: 170_812, sha256: "a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab", licence: "Anton-OFL.txt", folder: null },
  { id: "bebas-neue", name: "Bebas Neue", file: "BebasNeue-Regular.ttf", family: "Bebas Neue", bold: false, bytes: 61_400, sha256: "08e4623805102d819f58601e46e345648846075e363b2ceb23313c2d1c83ec73", licence: "BebasNeue-OFL.txt", folder: null },
  { id: "inter", name: "Inter", file: "Inter-Bold.ttf", family: "Inter", bold: true, bytes: 420_428, sha256: "288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f", licence: "Inter-OFL.txt", folder: null },
  { id: "archivo-black", name: "Archivo Black", file: "ArchivoBlack-Regular.ttf", family: "Archivo Black", bold: false, bytes: 90_988, sha256: "dd9a89a019b4849f66ab75455fe7bdf931311042cbb0f0f97acc061539703180", licence: "ArchivoBlack-OFL.txt", folder: "archivoblack" },
  { id: "barlow", name: "Barlow", file: "Barlow-Bold.ttf", family: "Barlow", bold: true, bytes: 108_220, sha256: "84e6a4d61e7c3e21f3c50ea6a4f7e5303a3467864c038be6ea3759bab8d547f9", licence: "Barlow-OFL.txt", folder: "barlow" },
  { id: "barlow-condensed", name: "Barlow Condensed", file: "BarlowCondensed-Bold.ttf", family: "Barlow Condensed", bold: true, bytes: 109_912, sha256: "e476562ec9c1e16cf16475895b511f08c804f438cc9a9f80a44ea50a0eeb5b65", licence: "BarlowCondensed-OFL.txt", folder: "barlowcondensed" },
  { id: "encode-sans-condensed", name: "Encode Sans Condensed", file: "EncodeSansCondensed-Bold.ttf", family: "Encode Sans Condensed", bold: true, bytes: 167_844, sha256: "a6896b28cc8e16fe8d1073c766127a07a9c89cc8f4df9ffac376a41ff4050b5f", licence: "EncodeSansCondensed-OFL.txt", folder: "encodesanscondensed" },
  { id: "fira-sans", name: "Fira Sans", file: "FiraSans-Bold.ttf", family: "Fira Sans", bold: true, bytes: 489_720, sha256: "a4d8e149ecdd4874a0726eb0af894488b3b31c423d6b0017c8f415ed1b795b45", licence: "FiraSans-OFL.txt", folder: "firasans" },
  { id: "fjalla-one", name: "Fjalla One", file: "FjallaOne-Regular.ttf", family: "Fjalla One", bold: false, bytes: 209_052, sha256: "ce3b299625abe3c76f8acd235b57b3e07ac6ee2d550e106a4b4e4d60095ae2ba", licence: "FjallaOne-OFL.txt", folder: "fjallaone" },
  { id: "ibm-plex-sans-condensed", name: "IBM Plex Sans Condensed", file: "IBMPlexSansCondensed-Bold.ttf", family: "IBM Plex Sans Condensed", bold: true, bytes: 112_228, sha256: "b65492d86cdd5cd9d43d2671b55d5d36fec36859fc8b08bc6aba78e441d6c849", licence: "IBMPlexSansCondensed-OFL.txt", folder: "ibmplexsanscondensed" },
  { id: "kanit", name: "Kanit", file: "Kanit-Bold.ttf", family: "Kanit", bold: true, bytes: 176_136, sha256: "5dec5b080dab13de9d2295437c0ff3ec05c9e75587dfc31358c005eb4efa5e70", licence: "Kanit-OFL.txt", folder: "kanit" },
  { id: "lato", name: "Lato", file: "Lato-Bold.ttf", family: "Lato", bold: true, bytes: 656_544, sha256: "8a0aace75d33794eece4b28187bfc1df0bbd2888b5d8a56e01788c8d65d16be1", licence: "Lato-OFL.txt", folder: "lato" },
  { id: "prompt", name: "Prompt", file: "Prompt-Bold.ttf", family: "Prompt", bold: true, bytes: 178_804, sha256: "02813ca4f93c1df27e271f10fef3db6e34e66751ae1f4a3ed82ae06cb20150ea", licence: "Prompt-OFL.txt", folder: "prompt" },
  { id: "saira-condensed", name: "Saira Condensed", file: "SairaCondensed-Bold.ttf", family: "Saira Condensed Condensed", bold: true, bytes: 96_428, sha256: "560297e4bccfb8c6e643095e716b5ea2ea9d7289801ddd79ab901698ffb0dee6", licence: "SairaCondensed-OFL.txt", folder: "sairacondensed" },
  { id: "titillium-web", name: "Titillium Web", file: "TitilliumWeb-Bold.ttf", family: "Titillium Web", bold: true, bytes: 59_884, sha256: "e2e8e1812041e2c5868f1d03ac24994312052c5381cca2e80748f08cb7e13093", licence: "TitilliumWeb-OFL.txt", folder: "titilliumweb" },
];

export function fontEntry(id: string): FontEntry | null {
  return FONTS.find((f) => f.id === id) ?? null;
}
