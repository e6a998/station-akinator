/* 全国版: 地方別圧縮データの復号（ブラウザ / Node 共用）
   build_app_data.py が生成する辞書＋整数ID＋三値文字列形式を、
   エンジンが扱う区間オブジェクトへ展開する。選択した地方分だけ展開する。 */
(function (global) {
  "use strict";
  var REGIONS = ["北海道・東北", "関東", "中部", "近畿", "中国・四国",
                 "九州・沖縄"];
  var RICH_FIELDS = ["parallel", "seaside", "river", "tunnel",
                     "level_crossing", "single_track", "day_sparse",
                     "fuji_view", "recent_opening", "electrified", "ic_card",
                     "tram_street", "valley_river",
                     "ac_electrified", "standard_gauge", "third_sector",
                     "heavy_snow"];
  var DIRECT_DESTS = ["池袋", "新宿", "東京", "横浜", "大宮", "千葉", "羽田空港", "成田空港", "札幌", "旭川", "函館", "新千歳空港", "釧路", "仙台", "盛岡", "青森", "秋田", "山形", "福島", "名古屋", "豊橋", "静岡", "長野", "新潟", "金沢", "大阪", "京都", "三ノ宮", "天王寺", "難波", "関西空港", "広島", "岡山", "下関", "松江", "鳥取", "福山", "高松", "松山", "徳島", "高知", "宇和島", "博多", "小倉", "熊本", "鹿児島中央", "大分", "長崎"];
  var ENDPOINT_FLAGS = ["transfer", "same_company_transfer",
                        "other_company_transfer", "terminus", "has_shin",
                        "has_direction", "has_kana", "has_mae", "branch"];
  var ENDPOINT_TRI = ["underground", "fastest_stop", "express_stop", "passing",
                      "near_school", "near_civic", "near_hospital", "near_landmark", "secluded",
                      "near_office", "near_entertainment", "near_tourist"];
  var SEGMENT_FLAGS = ["circular", "yamanote_terminus", "pref_cross",
                       "city_cross", "common_kanji", "name_contains"];

  function triValue(ch) {
    return ch === "2" ? null : ch === "1";
  }

  function decodeRegion(payload) {
    var d = payload.dict;
    function endpoint(row) {
      var st = {
        name: d.name[row[0]], group: d.group[row[1]],
        pref: d.pref[row[2]], city: d.city[row[3]],
        name_len: row[5], transfer_lines: row[6]
      };
      ENDPOINT_FLAGS.forEach(function (f, i) { st[f] = !!(row[4] & (1 << i)); });
      ENDPOINT_TRI.forEach(function (f, i) { st[f] = triValue(row[7][i]); });
      return st;
    }
    return payload.segments.map(function (row, idx) {
      var seg = {
        id: idx,
        line: d.line[row[0]], line_attr_name: d.lineAttr[row[1]],
        company: d.company[row[2]], category: d.category[row[3]],
        kind: d.kind[row[4]],
        regions: REGIONS.filter(function (_r, i) { return row[5] & (1 << i); }),
        region: payload.region,
        line_station_count: row[6] < 0 ? null : row[6],
        dist_km: row[7] / 1000,
        a: endpoint(row[9]), b: endpoint(row[10]),
        line_color_family: d.color[row[12]],
        numbering_letters: row[13] < 0 ? null : row[13],
        numbering_round: triValue(row[14]),
        max_cars: row[15] < 0 ? null : row[15],
        ambiguity: row[17] ? Object.fromEntries(row[17].split(",").map(
          function (kv) {
            var p = kv.split(":");
            return [d.ambQid[+p[0]], +p[1]];
          })) : undefined
      };
      SEGMENT_FLAGS.forEach(function (f, i) {
        seg[f] = !!(row[8] & (1 << i));
      });
      // OSM空間判定で埋めた区間（曖昧さのベース分をルールで持つため）
      seg.spatial_estimated = !!(row[8] & (1 << 6));
      RICH_FIELDS.forEach(function (f, i) { seg[f] = triValue(row[11][i]); });
      if (row[16]) {
        seg.line_direct = {};
        (payload.directDests || DIRECT_DESTS).forEach(function (dest, i) {
          seg.line_direct[dest] = triValue(row[16][i]);
        });
      } else {
        seg.line_direct = null;
      }
      return seg;
    });
  }

  /* 地方別データを全国プールに統合する（地方選択なし運用）。
     地方跨ぎ区間は両ファイルに入るため路線＋駅ペアで重複を除き、
     直通先は判明分を統合する（地方別ファイルはその地方の目的地分
     しか符号化していない）。 */
  function mergeNation(dataByRegion) {
    var byKey = {};
    var pool = [];
    REGIONS.forEach(function (region) {
      decodeRegion(dataByRegion[region]).forEach(function (s) {
        var names = [s.a.name, s.b.name].sort();
        var key = s.line + "|" + names.join("|");
        var prev = byKey[key];
        if (!prev) { byKey[key] = s; pool.push(s); return; }
        if (s.line_direct) {
          prev.line_direct = prev.line_direct || {};
          Object.keys(s.line_direct).forEach(function (dest) {
            if (s.line_direct[dest] !== null &&
                prev.line_direct[dest] == null) {
              prev.line_direct[dest] = s.line_direct[dest];
            }
          });
        }
      });
    });
    return pool;
  }

  /* 質問×区間の回答行列を Int8Array で事前計算する（属性の整数ID化）。
     -1=null / 0,1 / 0,1,2。曖昧さは疎なので通常配列のまま持つ。 */
  function buildMatrices(questions, segments, ambiguityOf) {
    var values = questions.map(function (q) {
      var row = new Int8Array(segments.length);
      segments.forEach(function (s, i) {
        var v = q.answer(s);
        row[i] = (v === null || v === undefined) ? -1
          : (q.type === "station" ? v : (v ? 1 : 0));
      });
      return row;
    });
    var ambiguities = questions.map(function (q) {
      return segments.map(function (s) { return ambiguityOf(s, q.id, q); });
    });
    return { values: values, ambiguities: ambiguities };
  }

  var api = { decodeRegion: decodeRegion, mergeNation: mergeNation,
              buildMatrices: buildMatrices, REGIONS: REGIONS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.NationalDecode = api;
})(typeof window !== "undefined" ? window : globalThis);
