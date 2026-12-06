import assert from "node:assert/strict";
import { indexedSeries, regionalSeries } from "../site/indicators.mjs";

assert.deepEqual(indexedSeries([100, 120, 110, null, 90], [2014, 2015, 2020, 2021, 2025], 2015), [null, 100, 110 / 120 * 100, null, 75]);
assert.deepEqual(indexedSeries([0, 5], [2015, 2025], 2015), [null, null]);
assert.deepEqual(indexedSeries([null, 5], [2015, 2025], 2015), [null, null]);
assert.deepEqual(regionalSeries([[2, 4], [6, 8], [null, 10]], "mean"), { values: [4, 6], coverage: 2 });
assert.deepEqual(regionalSeries([[2, 4], [6, 8], [null, 10]], "sum"), { values: [8, 12], coverage: 2 });
assert.deepEqual(regionalSeries([[0, 0], [1, null]], "sum"), { values: [0, 0], coverage: 1 });
assert.deepEqual(regionalSeries([[null, 4]], "mean"), { values: [null, null], coverage: 0 });
