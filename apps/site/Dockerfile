# The website: static files behind nginx. compose.yml sets PORT; the official image fills it into the
# config template at start (envsubst on /etc/nginx/templates/*.template).
FROM nginx:1.27.5-alpine
COPY security-headers.conf /etc/nginx/security-headers.conf
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY public/ /usr/share/nginx/html/
ENV PORT=8080
