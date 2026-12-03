#!/usr/bin/env node
/**
 * Draw a Windows .ico from a pet's idle frame.
 *
 * Runs under Electron (not plain Node) so it can decode WebP/SVG and
 * resample with the renderer's canvas, which is already a development
 * dependency. The deploy script calls it for the launcher shortcut icon.
 *
 * Usage: electron scripts/make-pet-icon.mjs <out.ico> <pets-dir> <pet-id> [preview.png]
 */

import { app, BrowserWindow } from "electron";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";

const ICON_SIZES = [256, 128, 64, 48, 32, 24, 16];
const MIME_TYPES = {
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

/** Runs inside the renderer: crop the first atlas cell and fit it into squares. */
function drawIcons({ dataUrl, frameWidth, frameHeight, sizes }) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onerror = () => reject(new Error("spritesheet failed to load"));
    image.onload = () => {
      try {
        const frame = document.createElement("canvas");
        frame.width = frameWidth;
        frame.height = frameHeight;
        const frameContext = frame.getContext("2d", {
          willReadFrequently: true,
        });
        frameContext.drawImage(
          image,
          0,
          0,
          frameWidth,
          frameHeight,
          0,
          0,
          frameWidth,
          frameHeight,
        );

        const pixels = frameContext.getImageData(
          0,
          0,
          frameWidth,
          frameHeight,
        ).data;
        let minX = frameWidth;
        let minY = frameHeight;
        let maxX = -1;
        let maxY = -1;
        for (let y = 0; y < frameHeight; y += 1) {
          for (let x = 0; x < frameWidth; x += 1) {
            if (pixels[(y * frameWidth + x) * 4 + 3] === 0) continue;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
        if (maxX < minX || maxY < minY) {
          reject(new Error("the idle frame is empty"));
          return;
        }

        const cropWidth = maxX - minX + 1;
        const cropHeight = maxY - minY + 1;
        const icons = {};
        for (const size of sizes) {
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const context = canvas.getContext("2d");
          context.imageSmoothingEnabled = true;
          context.imageSmoothingQuality = "high";
          const scale = Math.min(size / cropWidth, size / cropHeight);
          const drawWidth = Math.max(1, Math.round(cropWidth * scale));
          const drawHeight = Math.max(1, Math.round(cropHeight * scale));
          context.drawImage(
            frame,
            minX,
            minY,
            cropWidth,
            cropHeight,
            Math.floor((size - drawWidth) / 2),
            Math.floor((size - drawHeight) / 2),
            drawWidth,
            drawHeight,
          );
          icons[size] = canvas.toDataURL("image/png");
        }
        resolve(icons);
      } catch (error) {
        reject(error);
      }
    };
    image.src = dataUrl;
  });
}

/** Pack PNG-compressed images into an ICO container (Vista+ supports PNG). */
function buildIco(icons) {
  const sizes = Object.keys(icons)
    .map(Number)
    .sort((left, right) => right - left);
  const pngs = sizes.map((size) =>
    Buffer.from(icons[size].split(",")[1], "base64"),
  );
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size === 256 ? 0 : size, entry);
    header.writeUInt8(size === 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(pngs[index].length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += pngs[index].length;
  });
  return Buffer.concat([header, ...pngs]);
}

const [outPath, petsDir, petId, previewPath] = process.argv.slice(2);
if (!outPath || !petsDir || !petId) {
  console.error(
    "usage: electron make-pet-icon.mjs <out.ico> <pets-dir> <pet-id> [preview.png]",
  );
  process.exit(1);
}

const scratch = join(tmpdir(), `mcpet-icon-${process.pid}`);
mkdirSync(scratch, { recursive: true });
app.setPath("userData", scratch);

app.whenReady().then(async () => {
  try {
    const petDir = join(petsDir, petId);
    const manifest = JSON.parse(
      readFileSync(join(petDir, "pet.json"), "utf8"),
    );
    const frame = manifest.frame ?? { width: 192, height: 208 };
    const frameWidth = Number(frame.width);
    const frameHeight = Number(frame.height);
    if (!(frameWidth > 0) || !(frameHeight > 0)) {
      throw new Error(`pet "${petId}" has no usable frame size`);
    }

    const spritesheet = join(petDir, manifest.spritesheetPath);
    const mime = MIME_TYPES[extname(spritesheet).toLowerCase()];
    if (!mime) {
      throw new Error(`unsupported spritesheet type: ${spritesheet}`);
    }
    const dataUrl = `data:${mime};base64,${readFileSync(spritesheet).toString("base64")}`;

    const window = new BrowserWindow({
      show: false,
      webPreferences: { offscreen: true },
    });
    await window.loadURL("data:text/html,<html><body></body></html>");
    const icons = await window.webContents.executeJavaScript(
      `(${drawIcons.toString()})(${JSON.stringify({
        dataUrl,
        frameWidth,
        frameHeight,
        sizes: ICON_SIZES,
      })})`,
    );

    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, buildIco(icons));
    if (previewPath) {
      writeFileSync(
        previewPath,
        Buffer.from(icons[256].split(",")[1], "base64"),
      );
    }
    console.log(
      `icon: wrote ${outPath} (${ICON_SIZES.join(", ")} px from pet "${petId}")`,
    );
    window.destroy();
    try {
      rmSync(scratch, { recursive: true, force: true });
    } catch {
      // Electron may still hold cache files; the temp dir can be reaped later.
    }
    app.quit();
  } catch (error) {
    console.error("icon:", error?.message ?? error);
    app.exit(1);
  }
});
