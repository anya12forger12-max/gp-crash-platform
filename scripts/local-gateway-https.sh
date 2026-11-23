#!/usr/bin/env bash
# Local HTTPS front for the api-gateway, used by the release APK.
#
# The APK trusts the private CA in /home/anya/rudra/gp-tls (bundled at build
# time) and the gateway URL is editable in Settings > Connection, so a network
# change only needs a new server certificate signed by that same CA -- never a
# new APK. Pass the new LAN IP as the first argument; it defaults to this
# machine's first address.
set -euo pipefail

TLS_DIR="${GP_TLS_DIR:-$HOME/rudra/gp-tls}"
IP="${1:-$(hostname -I | awk '{print $1}')}"
NGINX_CONF="$TLS_DIR/nginx.conf"
NGINX_PREFIX=/tmp/opencode/gp-nginx-prefix

if [ ! -f "$TLS_DIR/ca.key" ] || [ ! -f "$TLS_DIR/ca.crt" ]; then
  echo "Missing private CA in $TLS_DIR — cannot issue a trusted certificate." >&2
  exit 1
fi

cd "$TLS_DIR"

cat > san.cnf <<EOF
[req]
distinguished_name = dn
req_extensions = v3_req
prompt = no
[dn]
CN = gp-gateway
[v3_req]
subjectAltName = @alt_names
[alt_names]
IP.1 = $IP
DNS.1 = localhost
EOF

cat > ext.cnf <<EOF
authorityKeyIdentifier=keyid,issuer
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=@alt_names
[alt_names]
IP.1=$IP
DNS.1=localhost
EOF

openssl genrsa -out gateway.key 2048 2>/dev/null
openssl req -new -key gateway.key -out gateway.csr -config san.cnf 2>/dev/null
openssl x509 -req -in gateway.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -out gateway.crt -days 825 -sha256 -extfile ext.cnf 2>/dev/null

mkdir -p "$NGINX_PREFIX"
if nginx -c "$NGINX_CONF" -p "$NGINX_PREFIX" -s reload 2>/dev/null; then
  echo "Reloaded HTTPS proxy."
else
  nginx -c "$NGINX_CONF" -p "$NGINX_PREFIX"
  echo "Started HTTPS proxy."
fi

echo "Gateway now available at https://$IP:8443"
echo "If the address changed, update Settings > Connection > Gateway URL in the APK."
