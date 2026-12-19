import { RaceRulesConfig } from '../../config/race-rules.config';
import { IFloorRating, IRaceFacts } from './race-rule.types';

// "Floor bounce": a stock that jumped a daily SMA (the floor) tends to climb from it to the next SMA above (the
// ceiling). Rated on how close it sits to the floor and how much room it has to the ceiling. Its own ordering on the
// board, apart from the race score.

const settings = () => RaceRulesConfig.dailySmaCross.rating;

// 1 on the floor, half at halfFloorAtr above it, near 0 past 1 ATR.
const floorFactor = (distanceAtr: number) => {
    const { onFloorAtr, halfFloorAtr } = settings();
    if (distanceAtr <= onFloorAtr) {
        return 1;
    }
    const spread = (halfFloorAtr - onFloorAtr) / Math.sqrt(Math.LN2);
    return Math.exp(-(((distanceAtr - onFloorAtr) / spread) ** 2));
};

// 1 without a ceiling, half at halfRoomAtr of room.
const roomFactor = (roomAtr: number | null) => (roomAtr === null ? 1 : roomAtr / (roomAtr + settings().halfRoomAtr));

export const floorRating = {
    id: 'floor-bounce',
    title: 'Floor bounce rating',
    describe: () => {
        const { onFloorAtr, halfFloorAtr, halfRoomAtr } = settings();
        return (
            `For stocks that crossed a daily SMA (the blinking rows): the SMA it jumped is the floor, the nearest daily SMA above the price the ceiling. ` +
            `Rating = 100 × floor × room, in daily ATRs at the price (the open, after the bell). Floor: full marks up to ${onFloorAtr} ATR above it, ` +
            `half at ${halfFloorAtr}, near zero past 1 ATR; close to the floor is the signal. Room: r ÷ (r + ${halfRoomAtr}), full marks without a ceiling, ` +
            `so a ceiling close above bites hard and open sky beats a far ceiling. The "Floor bounce" toggle shows only these stocks, ordered by it. ` +
            `It does not change the race score.`
        );
    },
    rate: (facts: IRaceFacts): IFloorRating | null => {
        const floor = facts.dailySmaFloor;
        if (!floor) {
            return null;
        }
        const ceiling = facts.dailySmaCeiling;
        const floorPart = floorFactor(floor.distanceAtr);
        const roomPart = roomFactor(ceiling ? ceiling.distanceAtr : null);
        return {
            rating: 100 * floorPart * roomPart,
            floor,
            ceiling,
            floorFactor: floorPart,
            roomFactor: roomPart,
        };
    },
};
