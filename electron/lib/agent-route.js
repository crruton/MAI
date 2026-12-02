/**
 * Маршрут модели на прогон (R3.1): клиент, модель, провайдер, возможности и то, что из них
 * следует, — транспорт (/responses), картинки, текстовый протокол инструментов. Меняется при
 * переходе на модель планирования (CC13.5), обратно и на запасную модель (CC13.2); сам ход может
 * отключить инструменты, картинки или перейти на /responses. Вынесено из runAgentInner без
 * изменения поведения.
 */
import { modelCapabilities } from './capabilities.js';

/**
 * @param {object} o
 * @param {object} o.provider
 * @param {string} o.model
 * @param {(provider: object) => object} o.makeClient клиент провайдера (с защитой текста)
 * @param {boolean} o.textToolsAllowed текстовый протокол разрешён настройками (CC13.4)
 */
export function createRoute({ provider, model, makeClient, textToolsAllowed }) {
  const route = {
    client: null,
    model: '',
    provider: null,
    caps: null,
    useResponses: false,
    textTools: false,
    useImages: false,
    /** Пересчитать производное от возможностей модели. */
    derive() {
      route.textTools = !route.caps.tools && textToolsAllowed;
      route.useResponses = route.caps.transport === 'responses';
      route.useImages = route.caps.vision;
    },
    /** Перейти на провайдера и модель: новый клиент, возможности и производное. */
    use(nextProvider, nextModel) {
      route.client = makeClient(nextProvider);
      route.model = nextModel;
      route.provider = nextProvider;
      route.caps = modelCapabilities(nextModel, nextProvider);
      route.derive();
    },
    /** Клиент, модель, провайдер и возможности — чтобы вернуться (с модели планирования). */
    snapshot() {
      return { client: route.client, model: route.model, provider: route.provider, caps: route.caps };
    },
    restore(saved) {
      Object.assign(route, saved);
      route.derive();
    },
  };
  route.use(provider, model);
  return route;
}
