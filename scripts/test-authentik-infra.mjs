/**
 * Инфраструктура витрины (E4.3, ADR 0140) без Docker: лимиты памяти и закреплённые образы,
 * blueprint источника «Keycloak MAI» и клиент `authentik` в realm согласованы, Keycloak
 * стартует (нет второго сборщика мусора) и выдаёт issuer по публичному адресу.
 * Живая проверка входа — infra/authentik/check-login.mjs при запущенных стеках.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  OK   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name} ${String(extra).slice(0, 300)}`);
  }
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const ak = parseYaml(read('infra/authentik/docker-compose.yml'));
const kc = parseYaml(read('infra/keycloak/docker-compose.yml'));
const realm = JSON.parse(read('infra/keycloak/realm-mai-code.json'));
// Свои теги YAML blueprint'а (!Find, !Env, …) — как строки: нужна только структура.
const tagged = read('infra/authentik/blueprints/keycloak-mai.yaml').replace(/!(Find|Env|Format|KeyOf)\b/g, '');
const bp = parseYaml(tagged);

console.log('[1] compose');
for (const [stack, c] of [['authentik', ak], ['keycloak', kc]]) {
  const services = Object.entries(c.services);
  check(`${stack}: у каждого сервиса mem_limit, cpus, pids_limit`, services.every(([, s]) => s.mem_limit && s.cpus && s.pids_limit), services.map(([n]) => n).join());
  check(`${stack}: образы закреплены (без latest)`, services.every(([, s]) => /:[\w.-]+$/.test(s.image) && !/:latest$/.test(s.image)));
  check(`${stack}: порты только на 127.0.0.1`, services.every(([, s]) => (s.ports || []).every((p) => String(p).startsWith('127.0.0.1:'))));
}
check('authentik: сервер и worker одной версии', ak.services.server.image === ak.services.worker.image);
check('authentik: blueprint смонтирован в worker', (ak.services.worker.volumes || []).some((v) => /blueprints:\/blueprints\/custom/.test(v)));
check('keycloak: нет второго сборщика мусора (JVM не стартовала)', !/Use\w+GC/.test(kc.services.keycloak.environment.JAVA_OPTS_APPEND || ''));
check('keycloak: публичный адрес фиксирует issuer, внутренние запросы — динамически', /localhost/.test(kc.services.keycloak.environment.KC_HOSTNAME) && kc.services.keycloak.environment.KC_HOSTNAME_BACKCHANNEL_DYNAMIC === 'true');

console.log('[2] blueprint ↔ realm');
const source = bp.entries.find((e) => e.model === 'authentik_sources_oauth.oauthsource');
const client = realm.clients.find((c) => c.clientId === 'authentik');
check('источник keycloak-mai, OIDC, привязка по email', source?.attrs.slug === 'keycloak-mai' && source.attrs.provider_type === 'openidconnect' && source.attrs.user_matching_mode === 'email_link');
check('клиент authentik в realm: конфиденциальный, callback на слаг источника', client && client.publicClient === false && client.redirectUris.includes('http://localhost:9000/source/oauth/callback/keycloak-mai/'));
check('consumer_key = clientId', source?.attrs.consumer_key === client?.clientId);
const mapper = client?.protocolMappers?.find((m) => m.config['claim.name'] === 'groups');
check('роли realm → claim groups (в userinfo)', mapper?.protocolMapper === 'oidc-usermodel-realm-role-mapper' && mapper.config['userinfo.token.claim'] === 'true');
const groupMap = bp.entries.find((e) => e.model === 'authentik_sources_oauth.oauthsourcepropertymapping');
check('маппинг групп — на каждую группу (group_id), не список', /group_id/.test(groupMap?.attrs.expression) && !/"groups"\s*:/.test(groupMap?.attrs.expression));
check('стандартные потоки применяются раньше источника', bp.entries.findIndex((e) => e.model === 'authentik_blueprints.metaapplyblueprint') < bp.entries.indexOf(source) && bp.entries.filter((e) => e.model === 'authentik_blueprints.metaapplyblueprint').length >= 2);
check('кнопка источника на странице входа', bp.entries.some((e) => e.model === 'authentik_stages_identification.identificationstage'));

console.log(`\nauthentik-infra: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
