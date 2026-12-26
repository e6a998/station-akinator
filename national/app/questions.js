/* 区間アキネーター全国版: 質問セット（ブラウザ / Node 共用）
   南関東版エンジンの質問定義を土台に、全国共通質問と地方条件付き
   ローカル質問の枠を足す。面白さ優先の原則により、駅名漢字カテゴリや
   ふりがな五十音行のような高識別・低面白さ質問は入れない。 */
(function (global) {
  "use strict";
  var engine = typeof module !== "undefined" && module.exports
    ? require("../../app/engine.js")
    : global.SegmentAkinator;
  var byId = {};
  engine.QUESTIONS.forEach(function (q) { byId[q.id] = q; });

  function pick(ids) {
    return ids.map(function (id) {
      if (!byId[id]) throw new Error("unknown question id: " + id);
      if (id === "cat_major") {
        // 注釈は全国の大手私鉄を網羅する（南関東版の注釈は関東の9社のみ）
        var q = Object.assign({}, byId[id]);
        q.note = "東武・西武・京成・京王・小田急・東急・京急・相鉄・" +
          "東京メトロ・名鉄・近鉄・南海・京阪・阪急・阪神・西鉄・" +
          "Osaka Metro（東京メトロ・Osaka Metroを含む）";
        return q;
      }
      // win_animal_name はエンジン側の拡張リスト（架空生物含む）をそのまま使う
      return byId[id];
    });
  }

  // 全国共通: 自動属性＋南関東で判明している濃い属性（他地方は null で
  // 期待情報量が自然に下がり、ほぼ出ない）
  var COMMON_IDS = [
    "pref_cross", "city_cross", "common_kanji", "name_contains",
    "parallel", "seaside", "river", "tunnel", "level_crossing",
    "single_track", "day_sparse", "dist_very_short", "topo_overlap",
    "topo_near_terminus", "tram_street", "dist_very_long",
    "near_school", "near_civic", "near_hospital", "near_landmark", "secluded",
    // valley_river（川や谷に沿う）は全国版では出題しない:
    // 市街地の川沿いと渓谷の境界が主観的で、非関東は判定データも
    // 無いため（2026-12-25判断）。南関東版では現行維持。
    "near_office", "near_entertainment", "near_tourist",
    "transfer", "same_company_transfer", "other_company_transfer",
    "underground", "terminus", "fastest_stop", "express_stop", "passing",
    "designated_city", "capital_city", "shinkansen_stop",
    "electrified", "ac_electrified", "standard_gauge", "cat_third_sector",
    "name_len4", "name_len2", "name_len3", "has_shin", "has_direction",
    "has_kana", "has_mae", "transfer_many",
    "kind_shinkansen", "kind_subway", "kind_mono_new", "kind_tram",
    "circular", "line_long", "line_short", "line_mid",
    "line_honsen", "line_kana", "cat_jr", "cat_major", "cat_public",
    "color_green", "color_warm", "color_blue",
    "numbering_2", "numbering_1", "numbering_round",
    "cars_10plus", "cars_6minus",
    "win_pref_river", "win_underground_parallel", "win_both_transfer4",
    "win_animal_name", "win_color_name", "win_seaside_river",
    "win_single_tunnel", "win_recent_opening"
  ];

  // 性格を語る全国共通質問（既存フィールドからの派生＋判明分だけ値を持つもの）
  // 駅述語の両方／片方／両方違うと重複する派生質問
  // （乗り換え非対称・その2駅とも乗り換えなし等）は体験として悪いため入れない
  // 「路線が枝分かれする駅」も入れない: 交差（八丁畷・品川）・合流
  // （調布）・終点ハブ（東京・池袋）・貨物線の分岐が混ざり、運用定義を
  // 作っても回答者の直感と安定して一致しないため（2026-12-24 判断）
  var LABELS_STATION = { both: "両方そう", one: "片方だけそう", none: "両方違う" };
  var DERIVED = [
    { id: "dist_long", text: "駅と駅の間が長めの区間ですか？",
      note: "目安は、駅同士の直線距離で2.5km以上です",
      type: "segment", tier: "S", hardness: 2,
      family: "distance_long",
      answer: function (s) { return s.dist_km >= 2.5; } },
    { id: "dist_short", text: "駅と駅の間が短めの区間ですか？",
      note: "目安は、駅同士の直線距離で0.8km以下です",
      type: "segment", tier: "S", hardness: 2,
      family: "distance_short",
      answer: function (s) { return s.dist_km <= 0.8; } },
    { id: "heavy_snow", text: "冬にたくさん雪が降る地域を走る区間ですか？",
      note: "国の豪雪地帯指定の目安です。北海道・東北・北陸・山陰など",
      type: "segment", tier: "S", hardness: 2, family: "snow",
      defaultAmbiguity: 0.25,
      answer: function (s) {
        return s.heavy_snow === undefined ? null : s.heavy_snow;
      } },
    { id: "ic_card", text: "その2駅でICカードが使えますか？",
      note: "Suica・ICOCAなどの交通系ICカードです。片方の駅だけ使える場合は「いいえ」と答えてください",
      type: "segment", tier: "A", hardness: 2, family: "ic",
      answer: function (s) {
        return s.ic_card === undefined ? null : s.ic_card;
      } }
  ];

  /* 地方条件付きローカル質問の枠。
     関東は南関東版の質問（山手線起終点・直通先8問）を使う。
     南関東外の関東区間では値は null（不明）になり、ほぼ出ない。
     他地方は地方ローカル直通先（LOCAL_DIRECT_SPECS）を持つ。 */
  var LOCAL_QUESTION_IDS = {
    "北海道・東北": [],
    "関東": ["yamanote_terminus", "direct_ikebukuro", "direct_shinjuku",
             "direct_tokyo", "direct_yokohama", "direct_omiya",
             "direct_chiba", "direct_haneda", "direct_narita"],
    "中部": [],
    "近畿": [],
    "中国・四国": [],
    "九州・沖縄": []
  };

  var LOCAL_DIRECT_SPECS = {
      "北海道・東北": [
          {
              "id": "direct_sapporo",
              "text": "その区間から、その路線を使って札幌まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。地下鉄の「さっぽろ」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "北海道",
              "dest": "札幌"
          },
          {
              "id": "direct_asahikawa",
              "text": "その区間から、その路線を使って旭川まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "北海道",
              "dest": "旭川"
          },
          {
              "id": "direct_hakodate",
              "text": "その区間から、その路線を使って函館まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「函館駅前」も含みます。「新函館北斗」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "北海道",
              "dest": "函館"
          },
          {
              "id": "direct_new_chitose_airport",
              "text": "その区間から、その路線を使って新千歳空港まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「南千歳」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "北海道",
              "dest": "新千歳空港"
          },
          {
              "id": "direct_kushiro",
              "text": "その区間から、その路線を使って釧路まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "北海道",
              "dest": "釧路"
          },
          {
              "id": "direct_sendai",
              "text": "その区間から、その路線を使って仙台まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「あおば通」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "東北",
              "dest": "仙台"
          },
          {
              "id": "direct_morioka",
              "text": "その区間から、その路線を使って盛岡まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "東北",
              "dest": "盛岡"
          },
          {
              "id": "direct_aomori",
              "text": "その区間から、その路線を使って青森まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「新青森」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "東北",
              "dest": "青森"
          },
          {
              "id": "direct_akita",
              "text": "その区間から、その路線を使って秋田まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "東北",
              "dest": "秋田"
          },
          {
              "id": "direct_yamagata",
              "text": "その区間から、その路線を使って山形まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "東北",
              "dest": "山形"
          },
          {
              "id": "direct_fukushima",
              "text": "その区間から、その路線を使って福島まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "東北",
              "dest": "福島"
          }
      ],
      "中部": [
          {
              "id": "direct_nagoya",
              "text": "その区間から、その路線を使って名古屋まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「名鉄名古屋」「近鉄名古屋」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中部",
              "dest": "名古屋"
          },
          {
              "id": "direct_toyohashi",
              "text": "その区間から、その路線を使って豊橋まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「新豊橋」「駅前」（東田本線）も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中部",
              "dest": "豊橋"
          },
          {
              "id": "direct_shizuoka",
              "text": "その区間から、その路線を使って静岡まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「新静岡」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中部",
              "dest": "静岡"
          },
          {
              "id": "direct_nagano",
              "text": "その区間から、その路線を使って長野まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中部",
              "dest": "長野"
          },
          {
              "id": "direct_niigata",
              "text": "その区間から、その路線を使って新潟まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中部",
              "dest": "新潟"
          },
          {
              "id": "direct_kanazawa",
              "text": "その区間から、その路線を使って金沢まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「北鉄金沢」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中部",
              "dest": "金沢"
          }
      ],
      "近畿": [
          {
              "id": "direct_osaka",
              "text": "その区間から、その路線を使って大阪まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「梅田」「大阪梅田」「東梅田」「西梅田」も含みます。「北新地」「新大阪」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "近畿",
              "dest": "大阪"
          },
          {
              "id": "direct_kyoto",
              "text": "その区間から、その路線を使って京都まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「京都河原町」「三条」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "近畿",
              "dest": "京都"
          },
          {
              "id": "direct_kobe",
              "text": "その区間から、その路線を使って三ノ宮まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「三宮」「神戸三宮」「三宮・花時計前」も含みます。「神戸」「高速神戸」「新神戸」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "近畿",
              "dest": "三ノ宮"
          },
          {
              "id": "direct_tennoji",
              "text": "その区間から、その路線を使って天王寺まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「大阪阿部野橋」「天王寺駅前」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "近畿",
              "dest": "天王寺"
          },
          {
              "id": "direct_osaka_namba",
              "text": "その区間から、その路線を使って難波まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「大阪難波」「なんば」「ＪＲ難波」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "近畿",
              "dest": "難波"
          },
          {
              "id": "direct_kansai_airport",
              "text": "その区間から、その路線を使って関西空港まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "近畿",
              "dest": "関西空港"
          }
      ],
      "中国・四国": [
          {
              "id": "direct_hiroshima",
              "text": "その区間から、その路線を使って広島まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。広電の「広島駅」も含みます。「本通」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中国",
              "dest": "広島"
          },
          {
              "id": "direct_okayama",
              "text": "その区間から、その路線を使って岡山まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「岡山駅前」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中国",
              "dest": "岡山"
          },
          {
              "id": "direct_shimonoseki",
              "text": "その区間から、その路線を使って下関まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「新下関」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中国",
              "dest": "下関"
          },
          {
              "id": "direct_matsue",
              "text": "その区間から、その路線を使って松江まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「松江しんじ湖温泉」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中国",
              "dest": "松江"
          },
          {
              "id": "direct_tottori",
              "text": "その区間から、その路線を使って鳥取まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中国",
              "dest": "鳥取"
          },
          {
              "id": "direct_fukuyama",
              "text": "その区間から、その路線を使って福山まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "中国",
              "dest": "福山"
          },
          {
              "id": "direct_takamatsu",
              "text": "その区間から、その路線を使って高松まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「高松築港」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "四国",
              "dest": "高松"
          },
          {
              "id": "direct_matsuyama",
              "text": "その区間から、その路線を使って松山まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「松山駅前」も含みます。「松山市」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "四国",
              "dest": "松山"
          },
          {
              "id": "direct_tokushima",
              "text": "その区間から、その路線を使って徳島まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "四国",
              "dest": "徳島"
          },
          {
              "id": "direct_kochi",
              "text": "その区間から、その路線を使って高知まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「高知駅前」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "四国",
              "dest": "高知"
          },
          {
              "id": "direct_uwajima",
              "text": "その区間から、その路線を使って宇和島まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "四国",
              "dest": "宇和島"
          }
      ],
      "九州・沖縄": [
          {
              "id": "direct_hakata",
              "text": "その区間から、その路線を使って博多まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「天神」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "九州・沖縄",
              "dest": "博多"
          },
          {
              "id": "direct_kokura",
              "text": "その区間から、その路線を使って小倉まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "九州・沖縄",
              "dest": "小倉"
          },
          {
              "id": "direct_kumamoto",
              "text": "その区間から、その路線を使って熊本まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「熊本駅前」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "九州・沖縄",
              "dest": "熊本"
          },
          {
              "id": "direct_kagoshima_chuo",
              "text": "その区間から、その路線を使って鹿児島中央まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「鹿児島中央駅前」も含みます。「鹿児島駅前」は含みません",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "九州・沖縄",
              "dest": "鹿児島中央"
          },
          {
              "id": "direct_oita",
              "text": "その区間から、その路線を使って大分まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "九州・沖縄",
              "dest": "大分"
          },
          {
              "id": "direct_nagasaki",
              "text": "その区間から、その路線を使って長崎まで乗り換えなしで行けますか？",
              "note": "平日の定期列車のみ。「長崎駅前」も含みます",
              "type": "segment",
              "scope": "line",
              "tier": "B",
              "hardness": 2,
              "family": "direct",
              "region": "九州・沖縄",
              "dest": "長崎"
          }
      ]
  };

  function localDirectQuestions(region) {
    return (LOCAL_DIRECT_SPECS[region] || []).map(function (spec) {
      var q = Object.assign({}, spec);
      q.answer = function (s) {
        if (!s.line_direct) return null;
        var v = s.line_direct[spec.dest];
        return v === undefined ? null : v;
      };
      return q;
    });
  }

  var REGIONS = ["北海道・東北", "関東", "中部", "近畿", "中国・四国",
                 "九州・沖縄"];
  var REGION_SLUGS = {
    "北海道・東北": "hokkaido-tohoku", "関東": "kanto", "中部": "chubu",
    "近畿": "kinki", "中国・四国": "chugoku-shikoku",
    "九州・沖縄": "kyushu-okinawa"
  };

  function questionsForRegion(region) {
    var local = LOCAL_QUESTION_IDS[region] || [];
    return pick(COMMON_IDS).concat(DERIVED, pick(local),
                                   localDirectQuestions(region));
  }

  /* 地方選択なし（全国一括）用の質問セット。全地方のローカル質問
     （山手線起終点・直通先48問）を入れ、対象地方の候補確率が
     閾値（既定60%）以上になるまで解禁しない。地方を聞かずに
     性格の質問だけで絞り、地方が濃厚になってから直通先で詰める。 */
  function questionsForNation(gateThreshold) {
    var threshold = gateThreshold == null ? 0.6 : gateThreshold;
    function gated(q, region) {
      var c = Object.assign({}, q);
      c.unlock = [{ region: region, threshold: threshold }];
      return c;
    }
    var qs = pick(COMMON_IDS).concat(DERIVED);
    REGIONS.forEach(function (region) {
      (LOCAL_QUESTION_IDS[region] || []).forEach(function (id) {
        qs.push(gated(pick([id])[0], region));
      });
      localDirectQuestions(region).forEach(function (q) {
        qs.push(gated(q, region));
      });
    });
    return qs;
  }

  var api = {
    REGIONS: REGIONS, REGION_SLUGS: REGION_SLUGS,
    COMMON_IDS: COMMON_IDS, DERIVED: DERIVED,
    LOCAL_QUESTION_IDS: LOCAL_QUESTION_IDS,
    LOCAL_DIRECT_SPECS: LOCAL_DIRECT_SPECS,
    questionsForRegion: questionsForRegion,
    questionsForNation: questionsForNation,
    LABELS_STATION: LABELS_STATION
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.NationalQuestions = api;
})(typeof window !== "undefined" ? window : globalThis);
