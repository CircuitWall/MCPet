import { app } from "electron";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { extname, join } from "node:path";
import {
  DEFAULT_ANIMATION_FPS,
  DEFAULT_PET_FRAME,
  MAX_ANIMATION_FPS,
  MAX_PET_FRAMES,
  PLACEHOLDER_PET,
  buildDefaultPetAnimations,
  type PetAnimationInfo,
  type PetFrameSpec,
  type PetManifest,
} from "../shared/types";

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const FILE_PATTERN = /^[A-Za-z0-9._-]+$/;
const ANIMATION_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_ANIMATIONS = 64;

interface ImageSize {
  width: number;
  height: number;
}

function petsRoot(): string {
  if (process.env["ELECTRON_RENDERER_URL"]) {
    return join(app.getAppPath(), "src/renderer/public/pets");
  }
  return join(__dirname, "../renderer/pets");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSvgSize(path: string): ImageSize | null {
  try {
    const text = readFileSync(path, "utf8").slice(0, 65_536);
    const tag = /<svg\b[^>]*>/i.exec(text)?.[0] ?? "";
    const attribute = (name: string): string | undefined =>
      new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "i").exec(tag)?.[1];
    const length = (value: string | undefined): number | null => {
      const match = value ? /^([\d.]+)(?:px)?$/i.exec(value.trim()) : null;
      return match ? Math.round(Number(match[1])) : null;
    };

    const width = length(attribute("width"));
    const height = length(attribute("height"));
    if (width && height) return { width, height };

    const viewBox = attribute("viewBox")
      ?.trim()
      .split(/[\s,]+/)
      .map(Number);
    if (
      viewBox?.length === 4 &&
      viewBox.every((value) => Number.isFinite(value)) &&
      viewBox[2] > 0 &&
      viewBox[3] > 0
    ) {
      return { width: Math.round(viewBox[2]), height: Math.round(viewBox[3]) };
    }
    return null;
  } catch {
    return null;
  }
}

function readImageSize(path: string): ImageSize | null {
  if (extname(path).toLowerCase() === ".svg") return readSvgSize(path);

  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(4_096);
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);

    if (bytes >= 24 && buffer.toString("ascii", 1, 4) === "PNG") {
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    }

    if (
      bytes >= 30 &&
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP"
    ) {
      let offset = 12;
      while (offset + 8 <= bytes) {
        const tag = buffer.toString("ascii", offset, offset + 4);
        const size = buffer.readUInt32LE(offset + 4);
        if (tag === "VP8X" && offset + 18 <= bytes) {
          return {
            width: 1 + buffer.readUIntLE(offset + 12, 3),
            height: 1 + buffer.readUIntLE(offset + 15, 3),
          };
        }
        if (tag === "VP8 " && offset + 18 <= bytes) {
          return {
            width: buffer.readUInt16LE(offset + 14) & 0x3fff,
            height: buffer.readUInt16LE(offset + 16) & 0x3fff,
          };
        }
        if (tag === "VP8L" && offset + 13 <= bytes) {
          const bits = buffer.readUInt32LE(offset + 9);
          return {
            width: (bits & 0x3fff) + 1,
            height: ((bits >>> 14) & 0x3fff) + 1,
          };
        }
        offset += 8 + size + (size & 1);
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // The descriptor may already be gone.
      }
    }
  }
}

function parseFrame(
  value: unknown,
  version: 2 | undefined,
  imageSize: ImageSize | null,
): PetFrameSpec | null {
  const raw = value === undefined
    ? version === 2
      ? { ...DEFAULT_PET_FRAME, rows: 11 }
      : { ...DEFAULT_PET_FRAME }
    : value;
  if (!isRecord(raw)) return null;

  const numbers = [raw.width, raw.height, raw.columns, raw.rows];
  if (
    !numbers.every(
      (entry) =>
        typeof entry === "number" && Number.isInteger(entry) && entry > 0,
    )
  ) {
    return null;
  }

  const frame: PetFrameSpec = {
    width: raw.width as number,
    height: raw.height as number,
    columns: raw.columns as number,
    rows: raw.rows as number,
  };
  const frameCount = frame.columns * frame.rows;
  if (
    !Number.isSafeInteger(frameCount) ||
    frameCount <= 0 ||
    frameCount > MAX_PET_FRAMES
  ) {
    return null;
  }

  // The declared grid must cover the atlas exactly.
  if (
    imageSize &&
    (imageSize.width !== frame.width * frame.columns ||
      imageSize.height !== frame.height * frame.rows)
  ) {
    return null;
  }

  return frame;
}

function animationsFit(
  animations: Record<string, PetAnimationInfo>,
  frameCount: number,
): boolean {
  for (const [name, animation] of Object.entries(animations)) {
    if (
      !ANIMATION_NAME_PATTERN.test(name) ||
      animation.frames.some((index) => index < 0 || index >= frameCount) ||
      !Object.hasOwn(animations, animation.fallback)
    ) {
      return false;
    }
  }
  return true;
}

function parseAnimations(
  value: unknown,
  frame: PetFrameSpec,
  frameCount: number,
): Record<string, PetAnimationInfo> | null {
  const animations = buildDefaultPetAnimations(frame.columns);
  if (value === undefined) {
    return animationsFit(animations, frameCount) ? animations : null;
  }
  if (!isRecord(value)) return null;

  const entries = Object.entries(value);
  if (entries.length > MAX_ANIMATIONS) return null;

  for (const [name, spec] of entries) {
    if (!ANIMATION_NAME_PATTERN.test(name) || !isRecord(spec)) return null;

    const rawFrames = spec.frames;
    if (
      !Array.isArray(rawFrames) ||
      rawFrames.length === 0 ||
      rawFrames.length > frameCount
    ) {
      return null;
    }

    const frames: number[] = [];
    for (const entry of rawFrames) {
      let index: number;
      if (typeof entry === "number") {
        index = entry;
      } else if (
        entry !== null &&
        typeof entry === "object" &&
        !Array.isArray(entry)
      ) {
        const cell = entry as Record<string, unknown>;
        const x = cell.x;
        const y = cell.y;
        if (
          typeof x !== "number" ||
          !Number.isInteger(x) ||
          x < 0 ||
          x >= frame.columns ||
          typeof y !== "number" ||
          !Number.isInteger(y) ||
          y < 0 ||
          y >= frame.rows
        ) {
          return null;
        }
        index = y * frame.columns + x;
      } else {
        return null;
      }
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= frameCount
      ) {
        return null;
      }
      frames.push(index);
    }

    let fps = DEFAULT_ANIMATION_FPS;
    if (spec.fps !== undefined) {
      if (
        typeof spec.fps !== "number" ||
        !Number.isFinite(spec.fps) ||
        spec.fps <= 0 ||
        spec.fps > MAX_ANIMATION_FPS
      ) {
        return null;
      }
      fps = spec.fps;
    }

    let loop = true;
    if (spec.loop !== undefined) {
      if (typeof spec.loop !== "boolean") return null;
      loop = spec.loop;
    }

    let fallback = "idle";
    if (spec.fallback !== undefined) {
      if (
        typeof spec.fallback !== "string" ||
        !ANIMATION_NAME_PATTERN.test(spec.fallback)
      ) {
        return null;
      }
      fallback = spec.fallback;
    }

    animations[name] = {
      frames,
      durations: Array.from({ length: frames.length }, () => 1_000 / fps),
      loop,
      fallback,
      builtIn: false,
    };
  }

  return animationsFit(animations, frameCount) ? animations : null;
}

function readManifest(directory: string, entryName: string): PetManifest | null {
  try {
    const manifestPath = join(directory, "pet.json");
    if (!statSync(manifestPath).isFile()) return null;

    const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<
      string,
      unknown
    >;
    if (typeof raw.id !== "string" || raw.id !== entryName || !ID_PATTERN.test(raw.id)) {
      return null;
    }
    if (typeof raw.displayName !== "string" || !raw.displayName.trim()) return null;
    if (typeof raw.description !== "string") return null;
    if (typeof raw.spritesheetPath !== "string" || !FILE_PATTERN.test(raw.spritesheetPath)) {
      return null;
    }

    const spritesheetPath = join(directory, raw.spritesheetPath);
    if (!existsSync(spritesheetPath)) return null;

    const version = raw.spriteVersionNumber === 2 ? (2 as const) : undefined;
    const frame = parseFrame(
      raw.frame,
      version,
      readImageSize(spritesheetPath),
    );
    if (!frame) return null;

    const animations = parseAnimations(
      raw.animations,
      frame,
      frame.columns * frame.rows,
    );
    if (!animations) return null;

    return {
      id: raw.id,
      displayName: raw.displayName.trim(),
      description: raw.description,
      spritesheetPath: raw.spritesheetPath,
      ...(version === 2 ? { spriteVersionNumber: 2 as const } : {}),
      frame,
      animations,
    };
  } catch {
    return null;
  }
}

export function listPets(): PetManifest[] {
  try {
    const root = petsRoot();
    const pets = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && ID_PATTERN.test(entry.name))
      .map((entry) => readManifest(join(root, entry.name), entry.name))
      .filter((pet): pet is PetManifest => pet !== null)
      .sort((left, right) => left.displayName.localeCompare(right.displayName));

    return pets.length > 0 ? pets : [{ ...PLACEHOLDER_PET }];
  } catch {
    return [{ ...PLACEHOLDER_PET }];
  }
}

export function getActivePet(activePetId: string): PetManifest {
  const pets = listPets();
  return pets.find((pet) => pet.id === activePetId) ?? pets[0] ?? { ...PLACEHOLDER_PET };
}
