import { seed, loginJourney, loadBoardJourney, moveCardJourney, options as opts } from './lib.js';

export const options = opts();
export const setup = seed;

// Weighted mix per iteration: 10% login, 60% load board, 30% move card.
export default function (data) {
  const roll = Math.random();
  if (roll < 0.1) loginJourney(data);
  else if (roll < 0.7) loadBoardJourney(data);
  else moveCardJourney(data);
}
