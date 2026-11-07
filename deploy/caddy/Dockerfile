# Caddy with the Cloudflare DNS module: certificates come through a DNS-01 challenge, so they can be issued
# before the domains point at this server, and api/www/@ can stay behind Cloudflare's proxy.
FROM caddy:2.11.7-builder AS build
RUN xcaddy build --with github.com/caddy-dns/cloudflare@v0.2.4

FROM caddy:2.11.7
COPY --from=build /usr/bin/caddy /usr/bin/caddy
