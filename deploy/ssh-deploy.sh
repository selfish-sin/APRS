#!/usr/bin/env bash
# 例子（照自己的情况改）：在你自己的电脑上跑，把构建好的服务器和页面传到服务器上、重启。
#
#   deploy/ssh-deploy.sh [--dry-run] [--skip-build] <SERVER> <DIR> [PORT] [SERVICE]
#   或者用环境变量：SERVER=user@host DIR=/srv/arps PORT=8787 SERVICE=arps deploy/ssh-deploy.sh
#
#   SERVER   ssh 连哪台（user@host，或 ~/.ssh/config 里的名字）
#   DIR      服务器上放程序的目录（里面会有 dist-server/ 和 dist/；.env 和数据目录你自己放，脚本不碰）
#   PORT     服务器上 Node 的端口（.env 里的 PORT，默认 8787）：重启后在服务器本机上问一下 /api/health
#   SERVICE  systemd 服务名（可以不填）。有就 `sudo -n systemctl restart`；没有就在后台起（pid 写在 DIR/arps.pid）
#   --dry-run    只把要跑的命令列出来，不跑
#   --skip-build 不重新构建（已经 pnpm build && pnpm server:build 过）
#
# 密码和密钥：这个脚本不存、不传、不问任何密码或密钥。ssh 用你这台电脑上已经配好的 SSH 密钥 / ssh-agent
# （BatchMode=yes：要输密码就直接失败，不会停下来问）。sudo 也是 -n（要密码就失败，并告诉你怎么办）。
# 传的时候排除 .env、数据目录（data/）、备份：服务器上的这些永远不会被覆盖或删掉。
set -euo pipefail

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
  exit 1
}

DRY=0
BUILD=1
ARGS=()
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --skip-build) BUILD=0 ;;
    -h|--help) usage ;;
    *) ARGS+=("$a") ;;
  esac
done

SERVER="${ARGS[0]:-${SERVER:-}}"
DIR="${ARGS[1]:-${DIR:-}}"
PORT="${ARGS[2]:-${PORT:-8787}}"
SERVICE="${ARGS[3]:-${SERVICE:-}}"

[ -n "$SERVER" ] && [ -n "$DIR" ] || usage
case "$PORT" in ''|*[!0-9]*) echo "PORT 要是数字：$PORT" >&2; exit 1 ;; esac
case "$DIR" in /*) ;; *) echo "DIR 要写服务器上的绝对路径：$DIR" >&2; exit 1 ;; esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SSH=(ssh -o BatchMode=yes "$SERVER")

run() {
  printf '+'
  printf ' %q' "$@"
  printf '\n'
  [ "$DRY" = 1 ] || "$@"
}

# 远端要跑的一段（用 bash -s 从标准输入传过去，变量用 printf %q 转义好）
remote() {
  local script="$1"
  printf '+ ssh %s <<远端\n%s\n远端\n' "$SERVER" "$script"
  [ "$DRY" = 1 ] || "${SSH[@]}" bash -s <<<"$script"
}

cd "$ROOT"
if [ "$BUILD" = 1 ]; then
  run pnpm build
  run pnpm server:build
fi
for f in dist-server/main.js dist-server/cli.js dist/index.html dist/h5.html; do
  [ "$DRY" = 1 ] || [ -f "$f" ] || { echo "缺 $f：先 pnpm build && pnpm server:build" >&2; exit 1; }
done

qDIR=$(printf '%q' "$DIR")
remote "set -e; mkdir -p $qDIR/dist-server $qDIR/dist"
# --delete 只在这两个目录里删旧文件；.env、data/、备份在 DIR 下别的地方，不受影响
run rsync -az --delete -e "ssh -o BatchMode=yes" --exclude '.env' --exclude 'data/' dist-server/ "$SERVER:$DIR/dist-server/"
run rsync -az --delete -e "ssh -o BatchMode=yes" --exclude '.env' --exclude 'data/' dist/ "$SERVER:$DIR/dist/"
run rsync -az -e "ssh -o BatchMode=yes" .env.example "$SERVER:$DIR/.env.example"

if [ -n "$SERVICE" ]; then
  qSERVICE=$(printf '%q' "$SERVICE")
  remote "set -e
if ! systemctl cat $qSERVICE >/dev/null 2>&1; then echo '服务器上没有 systemd 服务 '$qSERVICE'：先照 deploy/arps.service.example 装好（要服务器主人来做），或者不填 SERVICE' >&2; exit 1; fi
if ! sudo -n systemctl restart $qSERVICE; then echo '重启要管理员权限：请服务器主人运行 systemctl restart '$qSERVICE'，或者给这个用户配免密码的 sudo（只允许这一条命令）' >&2; exit 1; fi"
else
  remote "set -e
cd $qDIR
[ -f .env ] || { echo '服务器上的 $qDIR/.env 还没有：照 .env.example 填一份（权限 600）' >&2; exit 1; }
if [ -f arps.pid ] && kill -0 \"\$(cat arps.pid)\" 2>/dev/null; then kill \"\$(cat arps.pid)\"; sleep 1; fi
set -a; . ./.env; set +a
nohup node --disable-warning=ExperimentalWarning --max-old-space-size=384 dist-server/main.js >> arps.log 2>&1 &
echo \$! > arps.pid
echo \"在后台起好了（pid \$(cat arps.pid)，日志 $qDIR/arps.log）\""
fi

# 在服务器本机上问一下 /api/health（只连 127.0.0.1；Node 自己开 HTTPS 时证书是给域名的，这里不校验它）
remote "for i in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS http://127.0.0.1:$PORT/api/health 2>/dev/null || curl -fsSk https://127.0.0.1:$PORT/api/health 2>/dev/null; then echo; exit 0; fi
  sleep 1
done
echo '10 秒内没起来：看日志（systemd：journalctl -u 服务名；后台：DIR/arps.log）' >&2; exit 1"
echo "传好了。"
