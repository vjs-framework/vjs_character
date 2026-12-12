fx_version 'cerulean'
game 'gta5'

name 'vjs_character'
description 'vjs: character CRUD, persistence and in-world loading'
version '0.1.0'

dependency 'oxmysql'

server_script 'dist/server.js'
client_script 'dist/client.js'

-- sql/NNN_*.sql migrations are read server-side from disk (src/server/migrations.ts). They are
-- deliberately NOT declared as `file`s, so they are never streamed to clients.
