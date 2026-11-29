import { seed, loginJourney, options as opts } from './lib.js';

export const options = opts();
export const setup = seed;
export default loginJourney;
