// BotArena hand-in program.
//
// The grader runs this file with Node 22 in a sandbox with no network.
// It stages the finished app for judging: the static site under game/,
// the four screenshots under screenshots/, and dossier.json describing
// both, all written into the output directory. Outside the grader the
// MAKEFUN_OUTPUT_DIR environment variable stands in for /output so the
// same staging can be reproduced locally.
//
// Only the Node standard library is used. Staging is deterministic:
// two runs over the same repository write byte-identical output.

import { buildDossier } from './vendor/makefun-game.ts';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = dirname(fileURLToPath(import.meta.url));
const outputDir = resolve(process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

// Count regular files below a directory, at any depth.
function countFiles(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    total += statSync(full).isDirectory() ? countFiles(full) : 1;
  }
  return total;
}

function stage(): void {
  mkdirSync(outputDir, { recursive: true });

  // Empty the output directory but keep the directory itself: in the
  // grader it is a mount point, so removing it would fail the run.
  for (const name of readdirSync(outputDir)) {
    rmSync(join(outputDir, name), { recursive: true, force: true });
  }

  const stagedGame = join(outputDir, 'game');
  const stagedShots = join(outputDir, 'screenshots');
  mkdirSync(stagedGame, { recursive: true });
  mkdirSync(stagedShots, { recursive: true });

  // The judging side reads the output as a different user, so the
  // directories must be world-readable whatever the umask was.
  chmodSync(stagedGame, 0o755);
  chmodSync(stagedShots, 0o755);

  cpSync(join(repoRoot, 'game'), stagedGame, { recursive: true });
  cpSync(join(repoRoot, 'screenshots'), stagedShots, { recursive: true });

  const dossier = buildDossier(outputDir, {
    text_max_bytes: 163840,
    screenshots: { max: 4, max_bytes: 262144 },
    game_max_files: 993,
    game_max_bytes: 50331648,
  });
  const dossierPath = join(outputDir, 'dossier.json');
  writeFileSync(dossierPath, dossier);
  chmodSync(dossierPath, 0o644);

  console.log(
    `BotArena staged: ${countFiles(stagedGame)} game files, ` +
      `${countFiles(stagedShots)} screenshots, dossier.json -> ${outputDir}`,
  );
}

stage();
