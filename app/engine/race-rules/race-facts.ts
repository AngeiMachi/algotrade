import * as _ from 'lodash';
import moment from 'moment-timezone';

import { RaceRulesConfig } from '../../config/race-rules.config';
import { IQuoteIntervals } from '../../models/quote-data.model';
import { IDailyCandle } from './chart-patterns';
import { IDailySmaCross, IDailySmaLevel, IHourlyCandleFacts, IPremarketVolumeDay, IRaceFacts, RaceDirection } from './race-rule.types';

const NEW_YORK = 'America/New_York';

export interface IRaceFactsInput {
    quote: string;
    direction: RaceDirection;
    smaPeriod: number;
    previousClose: number;
    previousHigh: number | null;
    previousLow: number | null;
    atrPct: number;
    priorHourlyCloses: number[]; // 24-hour hourly closes before today's pre-market
    priorTradedHourlyCloses: number[]; // the same, skipping hours without trades
    reclaimSmaPeriod: number;
    yesterdayBelowReclaimSma: IYesterdayBelowSma | null;
    premarketVolumeHistory: IPremarketVolumeDay[]; // recent sessions' pre-market 5-minute volume
    priorDailyCloses: number[]; // daily closes before today, oldest first
    priorDailyCandles: IDailyCandle[]; // daily candles before today, oldest first (chart patterns)
    smaDailyCloses: number[]; // enough daily closes before today for the longest daily SMA, oldest first
    intervals: IQuoteIntervals; // 5-minute bars keyed by New York time
    premarketKeys: string[]; // today's pre-market bar keys, sorted
    bellKey: string;
    raceEnd: moment.Moment; // end of the latest candle in the race
    isAfterBell: boolean;
}

// Turns raw bars into the plain numbers every rule reads. No judgement happens here.
export const buildRaceFacts = (input: IRaceFactsInput): IRaceFacts => {
    const { direction, previousClose, intervals, premarketKeys } = input;
    const toDirectional = (value: number) => (direction === 'long' ? value : -value);
    const pctFrom = (value: number, base: number) => ((value - base) / base) * 100;

    const bars = premarketKeys.map((key) => intervals[key]);
    const openingBar = input.isAfterBell ? intervals[input.bellKey] : undefined;
    // After the bell the final board is judged on the open (SNOW Oct 9: last pre-market print exactly at
    // yesterday's close, then opened above yesterday's high).
    const price = openingBar ? openingBar.open : (_.last(bars) as { close: number }).close;
    const gapPct = toDirectional(pctFrom(price, previousClose));

    const hourlyCandles = buildHourlyCandles(input, toDirectional);
    const currentCandle = _.last(hourlyCandles) as IHourlyCandleFacts;
    const closesSoFar = [...input.priorHourlyCloses, ...completedCloses(hourlyCandles.slice(0, -1)), currentCandle.close];
    const sma = _.mean(_.takeRight(closesSoFar, input.smaPeriod));
    const tradedClosesSoFar = [
        ...input.priorTradedHourlyCloses,
        ...completedCloses(hourlyCandles.slice(0, -1).filter((candle) => candle.traded)),
        currentCandle.close,
    ];
    const reclaimSmaOf = (list: number[]) => (list.length >= input.reclaimSmaPeriod ? _.mean(_.takeRight(list, input.reclaimSmaPeriod)) : null);
    const reclaimReadings = [reclaimSmaOf(closesSoFar), reclaimSmaOf(tradedClosesSoFar)];
    const hasReclaimReadings = reclaimReadings.every((reading) => reading !== null);
    const reclaimSma = hasReclaimReadings ? stricterSma(reclaimReadings as number[], direction) : null;
    // Under the reclaim SMA only when both readings agree (the looser one is also above the price).
    const belowReclaimSma = hasReclaimReadings ? toDirectional(pctFrom(price, looserSma(reclaimReadings as number[], direction))) < 0 : null;
    const smaCushionPct = toDirectional(pctFrom(price, sma));
    const atrPct = input.atrPct > 0 ? input.atrPct : RaceRulesConfig.fallbackAtrPct;
    const completedClosesSoFar = [...input.priorHourlyCloses, ...completedCloses(hourlyCandles)];
    const rawSlopePct = smaChangePct(completedClosesSoFar, input.smaPeriod, RaceRulesConfig.scoring.smaSlope.lookbackHours);
    const smaSlopePct = rawSlopePct === null ? null : toDirectional(rawSlopePct);
    const priorSlopePct = smaChangePct(input.priorHourlyCloses, input.smaPeriod, RaceRulesConfig.scoring.smaSlope.lookbackHours);

    const previousExtreme = direction === 'long' ? input.previousHigh : input.previousLow;

    const reclaimSmaCushionPct = reclaimSma ? toDirectional(pctFrom(price, reclaimSma)) : null;

    const crosses = dailySmaCrosses(input.smaDailyCloses, price, direction);
    const bollingerBand = dailyBollingerBand(input.priorDailyCloses, price, direction);
    const bollingerCushionPct = bollingerBand ? toDirectional(pctFrom(price, bollingerBand)) : null;

    const premarketVolume = _.sumBy(bars, 'volume');
    const lastCandle = (_.last(premarketKeys) as string).substring(11, 16);
    const averagePremarketVolume = averageVolumeUntil(input.premarketVolumeHistory, lastCandle);

    return {
        quote: input.quote,
        direction,
        isAfterBell: input.isAfterBell,
        bellTime: input.bellKey.substring(11, 16),

        previousClose,
        previousExtreme,
        previousExtremeCushionPct: previousExtreme ? toDirectional(pctFrom(price, previousExtreme)) : null,
        price,
        gapPct,
        gapInAtr: input.atrPct > 0 ? gapPct / input.atrPct : 0,
        atrPct: input.atrPct,
        premarketVolume,
        premarketDollarVolume: _.sumBy(bars, (bar) => bar.volume * bar.close),
        averagePremarketVolume,
        relativeVolume: averagePremarketVolume ? premarketVolume / averagePremarketVolume : null,
        lastCandle,

        sma,
        smaCushionPct,
        smaStretchAtr: smaCushionPct / atrPct,
        smaSlopePct,
        smaSlopeAtr: smaSlopePct === null ? null : smaSlopePct / atrPct,
        priorSmaSlopeAtr: priorSlopePct === null ? null : toDirectional(priorSlopePct) / atrPct,
        hourlyCandles,
        smaTouches: hourlyCandles.filter((candle) => candle.wickVsSmaPct < 0).length,

        reclaimSma,
        reclaimSmaCushionPct,
        belowReclaimSma,
        yesterdayBelowReclaimSma: input.yesterdayBelowReclaimSma,
        reclaimedSma: !!input.yesterdayBelowReclaimSma && reclaimSmaCushionPct !== null && reclaimSmaCushionPct > 0,

        bollingerBand,
        bollingerCushionPct,
        priorDailyCandles: input.priorDailyCandles,
        dailySmaCrosses: crosses,
        dailySmaFloor: crosses.length > 0 ? nearestLevel(crosses, price, atrPct) : null,
        dailySmaCeiling: nearestLevel(
            dailySmaLevels(input.smaDailyCloses, price).filter((level) => toDirectional(price - level.sma) < 0),
            price,
            atrPct
        ),

        openingPrice: openingBar ? openingBar.open : null,
        openingGapPct: openingBar ? toDirectional(pctFrom(openingBar.open, previousClose)) : null,
        openingVsPreviousExtremePct: openingBar && previousExtreme ? toDirectional(pctFrom(openingBar.open, previousExtreme)) : null,
    };
};

// Average pre-market volume of past sessions from 04:00 up to and including the `lastCandle` 5-minute bar, so an
// 08:40 reading is compared with past 08:40 readings (pre-market volume piles up toward the bell).
const averageVolumeUntil = (history: IPremarketVolumeDay[], lastCandle: string): number | null => {
    if (history.length === 0) {
        return null;
    }
    return _.meanBy(history, (day) => _.sumBy(day.bars.filter((bar) => bar.time <= lastCandle), 'volume')) || null;
};

// Today's pre-market 5-minute bars grouped into hourly candles, each with the 20 SMA as it stood at that candle.
// Hours without trades carry the previous close, like the broker chart (see fillEmptyHours in alpaca-api).
// The 09:00 candle is still forming at the bell: on the chart it runs to 10:00, so a dip under the SMA in its
// pre-market half is not an hourly close (SNOW Oct 9: under at 09:25, the hourly candle closed far above).
const buildHourlyCandles = (input: IRaceFactsInput, toDirectional: (value: number) => number): IHourlyCandleFacts[] => {
    const { intervals, premarketKeys, raceEnd, smaPeriod, direction } = input;
    const keysByHour = _.groupBy(premarketKeys, (key) => key.substring(11, 13));
    const closes = [...input.priorHourlyCloses];
    const date = premarketKeys[0].substring(0, 10);
    const firstHour = Math.min(Number(premarketKeys[0].substring(11, 13)), 4);
    const lastHour = Math.min(Number(input.bellKey.substring(11, 13)), raceEnd.clone().subtract(1, 'minute').tz(NEW_YORK).hour());
    const hours = _.range(firstHour, lastHour + 1).map((hour) => String(hour).padStart(2, '0'));
    let previousClose = _.last(closes) ?? intervals[premarketKeys[0]].open;

    return hours
        .filter((hour) => keysByHour[hour] || closes.length > 0)
        .map((hour) => {
            const keys = keysByHour[hour] || [];
            const close = keys.length > 0 ? intervals[_.last(keys) as string].close : previousClose;
            const wick =
                keys.length === 0
                    ? close
                    : direction === 'long'
                    ? Math.min(...keys.map((key) => intervals[key].low))
                    : Math.max(...keys.map((key) => intervals[key].high));
            previousClose = close;
            const hourEnd = moment.tz(`${date} ${hour}:00:00`, 'YYYY-MM-DD HH:mm:ss', NEW_YORK).add(1, 'hour');
            const complete = !hourEnd.isAfter(raceEnd);

            const sma = _.mean(_.takeRight([...closes, close], smaPeriod));
            if (complete) {
                closes.push(close);
            }

            return {
                hour,
                close,
                sma,
                complete,
                traded: keys.length > 0,
                closeVsSmaPct: toDirectional(((close - sma) / sma) * 100),
                wickVsSmaPct: toDirectional(((wick - sma) / sma) * 100),
            };
        });
};

// Daily Bollinger band on the good side (upper for long, lower for short), with `price` standing in for today's close.
export const dailyBollingerBand = (priorCloses: number[], price: number, direction: RaceDirection): number | null => {
    const { periodDays, stdDevs } = RaceRulesConfig.bollinger;
    if (priorCloses.length < periodDays - 1) {
        return null;
    }
    const closes = [..._.takeRight(priorCloses, periodDays - 1), price];
    const mean = _.mean(closes);
    const deviation = Math.sqrt(_.meanBy(closes, (close) => (close - mean) ** 2));
    return direction === 'long' ? mean + stdDevs * deviation : mean - stdDevs * deviation;
};

// Each daily SMA of dailySmaCross.periods with `price` standing in for today's close, longest first.
const dailySmaLevels = (priorCloses: number[], price: number) =>
    RaceRulesConfig.dailySmaCross.periods
        .filter((period) => priorCloses.length >= period)
        .map((period) => ({ period, sma: _.mean([..._.takeRight(priorCloses, period - 1), price]) }));

// Daily SMAs yesterday closed on the bad side of (below for long) that `price` is now past, longest first.
const dailySmaCrosses = (priorCloses: number[], price: number, direction: RaceDirection): IDailySmaCross[] => {
    const yesterdayClose = _.last(priorCloses);
    if (yesterdayClose === undefined) {
        return [];
    }
    const toDirectional = (value: number) => (direction === 'long' ? value : -value);
    return dailySmaLevels(priorCloses, price)
        .map(({ period, sma }) => ({
            period,
            yesterdaySma: _.mean(_.takeRight(priorCloses, period)),
            sma,
            cushionPct: toDirectional(((price - sma) / sma) * 100),
        }))
        .filter((cross) => toDirectional(yesterdayClose - cross.yesterdaySma) < 0 && cross.cushionPct > 0);
};

// The level closest to `price`, with its distance in daily ATRs. Null for an empty list.
const nearestLevel = (levels: { period: number; sma: number }[], price: number, atrPct: number): IDailySmaLevel | null => {
    const nearest = _.minBy(levels, (level) => Math.abs(price - level.sma));
    return nearest ? { period: nearest.period, sma: nearest.sma, distanceAtr: (Math.abs(price - nearest.sma) / price) * 100 / atrPct } : null;
};

const completedCloses = (candles: IHourlyCandleFacts[]) => candles.filter((candle) => candle.complete).map((candle) => candle.close);

// Percent change of the `period` SMA over the last `lookback` closes. Null without enough history.
export const smaChangePct = (closes: number[], period: number, lookback: number): number | null => {
    if (closes.length < period + lookback) {
        return null;
    }
    const smaEndingAt = (end: number) => _.mean(closes.slice(end - period, end));
    const now = smaEndingAt(closes.length);
    const before = smaEndingAt(closes.length - lookback);
    return ((now - before) / before) * 100;
};

export interface IPriorHourlyCandle {
    key: string; // New York 'YYYY-MM-DD HH:mm:ss', candle start
    high: number;
    low: number;
    close: number;
    traded: boolean; // false for hours filled with the previous close
}

export interface IYesterdayBelowSma {
    openedAt: number; // yesterday's regular-session open
    smaAtOpen: number;
}

// The broker chart's hourly 200 SMA sits between two readings of our data: with empty hours filled, and with
// traded hours only (the broker skips empty hours but has overnight trades Alpaca lacks). Neither matches every
// chart, so "MA reclaimed" only counts a side of the SMA when both readings agree. `stricterSma` picks the reading
// that is harder to be on the good side of.
export const stricterSma = (readings: number[], direction: RaceDirection) => (direction === 'long' ? Math.max(...readings) : Math.min(...readings));
const looserSma = (readings: number[], direction: RaceDirection) => (direction === 'long' ? Math.min(...readings) : Math.max(...readings));

// Yesterday opened on the bad side of the hourly SMA (below for long, above for short) in both readings.
// The SMA at the open is the line entering the 09:00 candle.
export const yesterdayOpenedBelowSma = (
    candles: IPriorHourlyCandle[],
    yesterday: string,
    yesterdayOpen: number | null,
    period: number,
    direction: RaceDirection
): IYesterdayBelowSma | null => {
    if (!yesterdayOpen) {
        return null;
    }
    const smaBeforeOpen = (list: IPriorHourlyCandle[]) => {
        const end = _.findLastIndex(list, (candle) => candle.key < `${yesterday} 09:00:00`);
        return end + 1 >= period ? _.meanBy(list.slice(end - period + 1, end + 1), 'close') : null;
    };
    const readings = [smaBeforeOpen(candles), smaBeforeOpen(candles.filter((candle) => candle.traded))];
    if (readings.some((reading) => reading === null)) {
        return null;
    }
    const smaAtOpen = looserSma(readings as number[], direction);
    const openedBelow = direction === 'long' ? yesterdayOpen < smaAtOpen : yesterdayOpen > smaAtOpen;
    return openedBelow ? { openedAt: yesterdayOpen, smaAtOpen } : null;
};

export interface IDailySmas {
    fastSma: number;
    slowSma: number;
}

export interface IDailyTrend extends IDailySmas {
    priceAboveFast: boolean;
    priceAboveSlow: boolean;
    fastAboveSlow: boolean;
    isUptrend: boolean;
    isStrongUptrend: boolean;
    isDowntrend: boolean;
}

// Daily fast and slow SMA of closes before today. Null when there is not enough history for the slow one.
export const dailySmas = (dailyCandles: { close: number }[], fastDays: number, slowDays: number): IDailySmas | null => {
    if (dailyCandles.length < slowDays) {
        return null;
    }
    return {
        fastSma: _.meanBy(_.takeRight(dailyCandles, fastDays), 'close'),
        slowSma: _.meanBy(_.takeRight(dailyCandles, slowDays), 'close'),
    };
};

// Uptrend: today's price (the open, once the bell rings) is above both daily SMAs.
// Strong uptrend: an uptrend where the fast daily SMA is also above the slow one.
// Downtrend: the price is below both. Between the two SMAs it is neither.
export const dailyTrend = (smas: IDailySmas | null, price: number | null): IDailyTrend | null => {
    if (!smas || price === null) {
        return null;
    }
    const priceAboveFast = price > smas.fastSma;
    const priceAboveSlow = price > smas.slowSma;
    const fastAboveSlow = smas.fastSma > smas.slowSma;
    const isUptrend = priceAboveFast && priceAboveSlow;
    return {
        ...smas,
        priceAboveFast,
        priceAboveSlow,
        fastAboveSlow,
        isUptrend,
        isStrongUptrend: isUptrend && fastAboveSlow,
        isDowntrend: !priceAboveFast && !priceAboveSlow,
    };
};

// Average True Range over the last `period` daily candles, as a percent of the latest close.
export const averageTrueRangePct = (dailyCandles: { high: number; low: number; close: number }[], period: number): number => {
    const recent = _.takeRight(dailyCandles, period + 1);
    if (recent.length < 2) {
        return 0;
    }
    const trueRanges = recent
        .slice(1)
        .map((candle, index) => Math.max(candle.high - candle.low, Math.abs(candle.high - recent[index].close), Math.abs(candle.low - recent[index].close)));
    return (_.mean(trueRanges) / (_.last(recent) as { close: number }).close) * 100;
};
