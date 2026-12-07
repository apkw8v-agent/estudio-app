Estudio: PWA de apuntes de estudio + servidor Node sin dependencias (Node 18+, `node server.js`).
Env: UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, PEPPER, OWNER_KEY, AGENT_TOKEN_HASH (sha256 hex del token del agente), SETUP_TOKEN (solo para fijar la clave la primera vez), KEY_PREFIX (opcional, "estudio"), PORT.
Build: cd public && for f in icon-192 icon-512 icon-maskable-512; do base64 -d $f.b64 > $f.png; done
Acceso: todo /api/* exige sesion (login con clave) o Bearer token del agente. Los datos no son publicos.
API: GET/POST /api/entries {topic,title,source,body,tags[],order}; PUT/DELETE /api/entries/:id.
