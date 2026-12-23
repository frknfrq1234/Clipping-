#!/usr/bin/env bash
# Installs or updates ViralClip on a fresh Ubuntu or Debian server, with HTTPS.
#
#   curl -fsSL https://raw.githubusercontent.com/frknfrq1234/Clipping-/main/scripts/install.sh | sudo bash
#
# Run it again to update. Optional settings, as environment variables:
#   ADMIN_EMAIL, ADMIN_PASSWORD   the administrator account (asked for, or generated, when missing)
#   DOMAIN                        your own domain, already pointing at this server
#   WHISPER_MODEL                 tiny, base, small (default), medium, large-v3-turbo
set -Eeuo pipefail

REPO=${VIRALCLIP_REPO:-https://github.com/frknfrq1234/Clipping-.git}
REF=${VIRALCLIP_REF:-main}
DIR=${VIRALCLIP_DIR:-/opt/viralclip}
LOG=/var/log/viralclip-install.log
export HOME=${HOME:-/root} # missing when a cloud provider runs this at first boot

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nInstallation stopped: %s\n' "$*" >&2; exit 1; }

main() {
  [ "$(id -u)" = 0 ] || die "run it as root: put sudo before bash."
  command -v apt-get >/dev/null || die "this script needs Ubuntu or Debian. For other systems see docs/DEPLOYMENT.md."
  touch "$LOG" && chmod 600 "$LOG"
  trap 'printf "\nInstallation stopped at line %s. Details: %s\n" "$LINENO" "$LOG" >&2' ERR

  local free
  free=$(df -Pk / | awk 'NR==2 {print int($4 / 1048576)}')
  [ "$free" -ge 12 ] || [ -d "$DIR" ] || die "only $free GB of disk is free. ViralClip needs at least 12 GB, plus room for videos."

  read_settings
  open_firewall
  install_packages
  fetch_code
  write_env
  start
  report
}

read_settings() {
  NEW=1; [ -f "$DIR/.env" ] && NEW=0
  ADMIN_EMAIL=${ADMIN_EMAIL:-}; ADMIN_PASSWORD=${ADMIN_PASSWORD:-}; GENERATED=0
  [ $NEW = 1 ] || return 0
  if [ -z "$ADMIN_EMAIL" ] && { : </dev/tty; } 2>/dev/null; then
    read -rp "Email address for the administrator account: " ADMIN_EMAIL </dev/tty
  fi
  [[ "$ADMIN_EMAIL" =~ ^[^[:space:]\'@]+@[^[:space:]\'@]+\.[^[:space:]\'@]+$ ]] || die "ADMIN_EMAIL is missing or isn't an email address."
  if [ -z "$ADMIN_PASSWORD" ]; then
    ADMIN_PASSWORD=$(random 10); GENERATED=1
  fi
  [ ${#ADMIN_PASSWORD} -ge 10 ] || die "ADMIN_PASSWORD needs at least 10 characters."
  case "$ADMIN_PASSWORD" in *\'* | *\\* | *$'\n'*) die "ADMIN_PASSWORD can't contain a single quote or a backslash." ;; esac
}

random() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }

# Oracle's Ubuntu images reject everything except SSH. This runs before Docker is installed, so that
# saving the rules doesn't also save Docker's own.
open_firewall() {
  command -v iptables >/dev/null || return 0
  local line port changed=0
  line=$(iptables -L INPUT --line-numbers -n 2>/dev/null | awk '$2 == "REJECT" || $2 == "DROP" {print $1; exit}')
  [ -n "$line" ] || return 0
  for port in 80 443; do
    if ! iptables -C INPUT -p tcp --dport $port -j ACCEPT 2>/dev/null; then
      iptables -I INPUT "$line" -p tcp --dport $port -j ACCEPT
      changed=1
    fi
  done
  if [ $changed = 1 ] && ! command -v docker >/dev/null && command -v netfilter-persistent >/dev/null; then
    netfilter-persistent save >>"$LOG" 2>&1
  fi
}

install_packages() {
  say "Installing Docker"
  export DEBIAN_FRONTEND=noninteractive
  # On a new server the system may still be updating itself; wait for it instead of failing.
  apt-get -o DPkg::Lock::Timeout=600 update >>"$LOG" 2>&1
  apt-get -o DPkg::Lock::Timeout=600 install -y ca-certificates curl git >>"$LOG" 2>&1
  if ! docker compose version >/dev/null 2>&1; then
    curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
    sh /tmp/get-docker.sh >>"$LOG" 2>&1
  fi
  systemctl enable --now docker >>"$LOG" 2>&1
}

fetch_code() {
  say "Downloading ViralClip"
  mkdir -p "$DIR"; cd "$DIR"
  [ -d .git ] || git init -q
  git remote get-url origin >/dev/null 2>&1 || git remote add origin "$REPO"
  git fetch -q --depth 1 origin "$REF"
  git checkout -q --force --detach FETCH_HEAD
}

public_ip() {
  local url ip
  for url in https://api.ipify.org https://ipv4.icanhazip.com https://checkip.amazonaws.com; do
    ip=$(curl -4 -fsS -m 10 "$url" 2>/dev/null | tr -d '[:space:]') || true
    if [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then echo "$ip"; return; fi
  done
  return 1
}

# set_env NAME VALUE: values are single-quoted, so Docker Compose takes them literally.
set_env() {
  NAME=$1 VALUE=$2 awk 'BEGIN {n = ENVIRON["NAME"]; line = n "=\x27" ENVIRON["VALUE"] "\x27"}
    index($0, n "=") == 1 {if (!done) print line; done = 1; next} {print} END {if (!done) print line}' .env >.env.new
  cat .env.new >.env && rm .env.new
}

write_env() {
  umask 077
  if [ $NEW = 1 ]; then
    if [ -z "${DOMAIN:-}" ]; then
      local ip
      ip=$(public_ip) || die "the server's public address couldn't be found. Set DOMAIN and run this again."
      DOMAIN=${ip//./-}.sslip.io # a free name that always points at this address
    fi
    cp .env.example .env
    set_env SECRET_KEY "$(random 32)"
    set_env POSTGRES_PASSWORD "$(random 24)"
    set_env BOOTSTRAP_ADMIN_EMAIL "$ADMIN_EMAIL"
    set_env BOOTSTRAP_ADMIN_PASSWORD "$ADMIN_PASSWORD"
    set_env COMPOSE_PROFILES https
  fi
  if [ -n "${DOMAIN:-}" ]; then
    [[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || die "DOMAIN should be a plain name such as clips.example.com."
    set_env DOMAIN "$DOMAIN"
    set_env APP_URL "https://$DOMAIN"
  fi
  if [ -n "${WHISPER_MODEL:-}" ]; then set_env WHISPER_MODEL "$WHISPER_MODEL"; fi
  DOMAIN=$(sed -n "s/^DOMAIN='\{0,1\}\([^']*\)'\{0,1\}$/\1/p" .env)
}

start() {
  say "Building and starting. This takes 5 to 15 minutes the first time"
  docker compose up -d --build --remove-orphans --wait --wait-timeout 300 >>"$LOG" 2>&1 || {
    docker compose ps -a; docker compose logs --tail 30 api worker
    die "a part didn't start. Everything is in $LOG"
  }
  docker image prune -f >>"$LOG" 2>&1
}

# A trusted certificate is proof that the internet can reach ports 80 and 443 here.
https_works() {
  local opts=(-fsS -m 10 -o /dev/null --resolve "$DOMAIN:443:127.0.0.1")
  [ "$DOMAIN" = localhost ] && opts+=(-k)
  curl "${opts[@]}" "https://$DOMAIN/api/health" 2>/dev/null
}

report() {
  say "Getting the HTTPS certificate"
  local ok=0
  for _ in $(seq 40); do
    if https_works; then ok=1; break; fi
    sleep 5
  done
  if [ $ok = 1 ]; then
    say "ViralClip is running at https://$DOMAIN"
  else
    cat <<TEXT

ViralClip is running, but https://$DOMAIN has no certificate yet.
 - Most often, ports 80 and 443 are still closed at your hosting provider. On Oracle Cloud, add them
   to the subnet's security list. The server keeps trying and finishes by itself, within a few hours.
   To try again right away: cd $DIR && sudo docker compose restart caddy
 - To see the reason: cd $DIR && sudo docker compose logs caddy
TEXT
  fi
  if [ $NEW = 1 ]; then
    echo "    Sign in as: $ADMIN_EMAIL"
    if [ $GENERATED = 1 ]; then echo "    Password:   $ADMIN_PASSWORD   (change it in Settings > Account)"; fi
  fi
  echo "    Settings:   $DIR/.env"
}

# Commands inside must not read the rest of this script when it is piped into bash.
main </dev/null
