#!/usr/bin/env bash
# Converte os quadros gravados por apps/desktop/e2e/demo.spec.ts em GIF para o README.
# Uso: scripts/demo-gif.sh <BF_DEMO_DIR> [saída.gif]   (precisa de ffmpeg no PATH ou em $FFMPEG)
set -euo pipefail
dir="${1:?uso: scripts/demo-gif.sh <BF_DEMO_DIR> [saida.gif]}"
out="${2:-assets/demo.gif}"
ff="${FFMPEG:-ffmpeg}"
command -v "$ff" >/dev/null || { echo "ffmpeg não encontrado (instale ou defina FFMPEG)" >&2; exit 1; }
[ -f "$dir/frames.ffconcat" ] || { echo "rode antes: BF_DEMO_DIR=$dir pnpm --filter @babelforge/desktop e2e demo" >&2; exit 1; }
mkdir -p "$(dirname "$out")"
(cd "$dir" && "$ff" -v error -y -f concat -safe 0 -i frames.ffconcat \
  -vf "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" \
  -loop 0 "$(realpath -m "$OLDPWD/$out")")
ls -la "$out"
