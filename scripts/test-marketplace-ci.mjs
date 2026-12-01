/**
 * CI-шаблон публикации в витрину (E4.5, E4.7): порядок гейтов, деплой только после гейтов,
 * публикация только после деплоя, расписание не деплоит, образы закреплены.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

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
const ci = parse(fs.readFileSync(path.join(root, 'ci/marketplace-publish.gitlab-ci.yml'), 'utf8'));
const job = (n) => ({ ...(ci[n].extends ? ci[ci[n].extends] : {}), ...ci[n] });
const rules = (n) => (job(n).rules || []).map((r) => r.if).join(' | ');
const script = (n) => (job(n).script || []).join('\n');

check('стадии: проверка → гейты → деплой → публикация', ci.stages.join() === 'marketplace-check,marketplace-gates,marketplace-deploy,marketplace-publish');
check('проверка манифеста и образ для гейтов (dotenv)', /app-manifest-check\.mjs mai-app\.yaml/.test(script('marketplace:check')) && job('marketplace:check').artifacts.reports.dotenv === 'marketplace.env');
check('гейты: hadolint и Trivy, HIGH для confidential и restricted', /hadolint/.test(script('marketplace:dockerfile')) && /trivy image --exit-code 1/.test(script('marketplace:image-scan')) && /confidential\|restricted\) SEV=CRITICAL,HIGH/.test(script('marketplace:image-scan')));
check('деплой — после проверки и обоих гейтов', ['marketplace:check', 'marketplace:dockerfile', 'marketplace:image-scan'].every((n) => job('marketplace:deploy').needs.includes(n)));
check('деплой только рендерит (--k8s-only) и ждёт rollout', /--k8s-only/.test(script('marketplace:deploy')) && /rollout status/.test(script('marketplace:deploy')));
check('публикация в Authentik — после деплоя', job('marketplace:publish').needs.join() === 'marketplace:deploy' && /marketplace-publish\.mjs mai-app\.yaml$/m.test(script('marketplace:publish')));
check('деплой и публикация — только основная ветка, не по расписанию', ['marketplace:deploy', 'marketplace:publish'].every((n) => /CI_DEFAULT_BRANCH && \$CI_PIPELINE_SOURCE != "schedule"/.test(rules(n)) && !/merge_request/.test(rules(n))));
check('снятие — только по расписанию и с --apply', /schedule" && \$MAI_MARKETPLACE_EXPIRE == "true"/.test(rules('marketplace:expire')) && /marketplace-expire\.mjs --apply/.test(script('marketplace:expire')));
const images = Object.values(ci).filter((j) => j && j.image).map((j) => (typeof j.image === 'string' ? j.image : j.image.name));
check('образы закреплены, без latest', images.length >= 3 && images.every((i) => /:[\w.-]+$/.test(i) && !/:latest$/.test(i)), images.join());

console.log(`\nmarketplace-ci: ${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
