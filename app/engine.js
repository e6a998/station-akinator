/* 区間アキネーター ゲームエンジン（ブラウザ / Node 共用） */
(function (global) {
  "use strict";

  // 安定性ティア（属性の変わりにくさ）。質問選択の重みにだけ使う。
  var TIER = {
    S: { weight: 1.0 },
    A: { weight: 0.95 },
    B: { weight: 0.85 }
  };
  /* 答えにくさ（人間の認知負荷）。安定性とは別軸で、質問ごとの
     hardness（1〜3）で持つ。不明率・誤答率は尤度側に入れる。
     期待情報量は「わからない」の確率を含めて計算するので、
     答えにくい質問は情報利得が自動的に下がる（別途の割引はしない）。
     Lv.1: 駅名・ラインカラー・事業者カテゴリ・地下駅・海など即答できるもの
     Lv.2: 乗り換え・停車種別・都道府県境・川・トンネル・直通先など乗車体験で分かるもの
     Lv.3: 市区町村境・踏切・ナンバリング形式・最大編成両数など
           意識して見ていないと分からないもの */
  var ANSWERABILITY = {
    1: { unknown: 0.04, error: 0.025 },
    2: { unknown: 0.12, error: 0.06 },
    3: { unknown: 0.32, error: 0.12 }
  };
  function answerRates(question) {
    var base = ANSWERABILITY[question.hardness] || ANSWERABILITY[2];
    return {
      unknown: question.unknownRate !== undefined ? question.unknownRate : base.unknown,
      error: question.errorRate !== undefined ? question.errorRate : base.error
    };
  }
  var CATEGORY_WEIGHT = { segment: 1.15, station: 1.0, line: 0.8 };
  // 駅名系は情報量が大きく序盤を独占しやすいため、最初の3問では出さない。
  var NAME_QUESTION_IDS = {
    common_kanji: true, name_contains: true,
    name_len2: true, name_len3: true, name_len4: true,
    has_shin: true, has_direction: true, has_kana: true,
    has_mae: true
  };
  // 文字数系は互いに強く相関するので、1ゲーム最大1問まで。
  var NAME_LENGTH_IDS = { name_len2: true, name_len3: true, name_len4: true };
  /* 似た質問・包含関係にある質問の連発ガード。
     同じ family は上限回数まで、2回目以降はスコアを累乗で割り引く
     （questionScore 参照）。包含関係の例:
     - 都道府県境 ⊂ 市区町村境、駅名包含 ⇒ 共通漢字
     - 乗り換え = 同社乗り換え ∪ 他社乗り換え、4路線以上 ⊂ 3路線以上 ⊂ 乗り換え
     - 最速達停車 ⇒ 速達停車、交流電化 ⊂ 電化、政令市と県庁所在地は重なる
     - 距離・駅数・編成両数・ナンバリング英字数は閾値の包含・排他
     - 駅名系（共通漢字・包含・文字数・新/方向/かな/前）は family を
       "name" に統一し、合計4問まで（従来は分割され平均4問超出ていた）
     - 周囲施設系（学校・市役所・病院・名所・オフィス・繁華街・観光・
       秘境・谷沿い）は family を "surroundings" に統一し合計4問まで
     family を跨ぐ類似は SIMILAR_GROUPS でさらに割り引く。 */
  var FAMILY_LIMITS = {
    distance_short: 1, distance_long: 1, line_size: 2, city_scale: 2,
    name: 4, transfer: 3, stopping: 3, direct: 3, surroundings: 4,
    geography: 3, kind: 3, color: 2, numbering: 2, cars: 1,
    border: 2, electrified: 3, winning: 3, line_name: 2, topology: 2
  };
  var FAMILY_LIMIT_DEFAULT = 3;
  /* family を跨ぐ類似グループ。既に聞いた同グループ質問の数だけ
     スコアに factor を累乗で掛ける（上限は設けない。終盤の決め手
     として必要な場合は割引を受けてでも選ばれ得る）。
     prefix は直通先（direct_*）のような可変ID用。 */
  var SIMILAR_GROUPS = [
    // 駅名・路線名の文字列系（動物・色のウイニングラン含む）
    { ids: ["common_kanji", "name_contains", "name_len2", "name_len3",
            "name_len4", "has_shin", "has_direction", "has_kana",
            "has_mae", "line_honsen", "line_kana",
            "win_animal_name", "win_color_name"], factor: 0.55 },
    // 乗り換え・ターミナル性
    { ids: ["transfer", "same_company_transfer", "other_company_transfer",
            "transfer_many", "win_both_transfer4", "shinkansen_stop"],
      factor: 0.5 },
    // 路線種別・地下・軌間（地下鉄⇔地下駅、路面電車⇔併用軌道、
    // 新幹線⇔新幹線停車駅・標準軌の重なり）
    { ids: ["kind_shinkansen", "kind_subway", "kind_mono_new",
            "kind_tram", "circular", "tram_street", "underground",
            "shinkansen_stop", "standard_gauge"], factor: 0.75 },
    // 周囲施設・都市規模（市役所近接⇔政令市・県庁所在地の重なり）
    { ids: ["near_school", "near_civic", "near_hospital", "near_landmark",
            "near_office", "near_entertainment", "near_tourist",
            "secluded", "valley_river", "designated_city", "capital_city"],
      factor: 0.6 },
    // 地形・水辺（川・谷・海・トンネル・踏切と複合ウイニングラン）
    { ids: ["river", "tunnel", "level_crossing", "valley_river",
            "seaside", "win_pref_river", "win_seaside_river",
            "win_single_tunnel"], factor: 0.8 },
    // 終点まわり（終点駅そのもの ⇔ 終点から2区間以内）
    { ids: ["terminus", "topo_near_terminus"], factor: 0.6 },
    // 並行・重複系統
    { ids: ["parallel", "topo_overlap", "win_underground_parallel"],
      factor: 0.65 },
    // 電化・IC・軌間（路線単位の設備系）
    { ids: ["electrified", "ac_electrified", "ic_card",
            "standard_gauge"], factor: 0.8 },
    // 停車種別・頻度（速達停車・通過・日中低頻度）
    { ids: ["fastest_stop", "express_stop", "passing", "day_sparse"],
      factor: 0.65 },
    // 直通先・山手線起終点（ネットワーク到達性）
    { prefix: "direct_", ids: ["yamanote_terminus"], factor: 0.5 },
    // ラインカラー（緑/暖色/青は排他的な分割）
    { ids: ["color_green", "color_warm", "color_blue"], factor: 0.45 },
    // 路線の駅数（10以下/20以上/30以上は閾値の包含）
    { ids: ["line_short", "line_mid", "line_long"], factor: 0.5 },
    // 駅間距離（短い側・長い側の閾値の包含・対向）
    { ids: ["dist_very_short", "dist_short", "dist_long",
            "dist_very_long"], factor: 0.55 },
    // 複合ウイニングランと、その構成要素の単独質問
    { ids: ["win_pref_river", "pref_cross", "river"], factor: 0.5 },
    { ids: ["win_seaside_river", "seaside", "river"], factor: 0.5 },
    { ids: ["win_single_tunnel", "single_track", "tunnel"], factor: 0.5 },
    { ids: ["win_underground_parallel", "underground", "parallel"],
      factor: 0.5 }
  ];
  function similarGroupCount(group, askedIds) {
    var count = 0;
    (group.ids || []).forEach(function (id) {
      if (askedIds[id]) count++;
    });
    if (group.prefix) {
      for (var id in askedIds) {
        if (id.indexOf(group.prefix) === 0) count++;
      }
    }
    return count;
  }
  function inSimilarGroup(group, questionId) {
    if (group.ids && group.ids.indexOf(questionId) >= 0) return true;
    return !!(group.prefix && questionId.indexOf(group.prefix) === 0);
  }
  function stationCount(seg, fn) {
    var a = fn(seg.a), b = fn(seg.b);
    if (a === null || a === undefined || b === null || b === undefined) return null;
    return (a ? 1 : 0) + (b ? 1 : 0);
  }

  /* 駅名のどちらかに指定の漢字のいずれかが入っているか。
     動物・色の質問では、動物／色の意味で読まれない漢字
     （馬・熊・牛・金一般・銀など）は集合に入れない。
     ただし「黄金」「金光」の金は金色の意味で読まれるため
     色の質問で例外として数える（金山・金沢・小金井等は数えない）。 */
  function nameHasAny(seg, chars) {
    for (var i = 0; i < chars.length; i++) {
      if (seg.a.name.indexOf(chars[i]) >= 0 ||
          seg.b.name.indexOf(chars[i]) >= 0) return true;
    }
    return false;
  }
  function bothAnd(seg, fn) {
    var a = fn(seg.a), b = fn(seg.b);
    if (a === null || a === undefined || b === null || b === undefined) return null;
    return !!(a && b);
  }

  /* 都市規模の駅述語（地方選択なしで全国を割る質問用）。
     city は東京23区・政令指定都市では区単位（例: 千代田区、
     横浜市港北区）、それ以外は市町村名。 */
  var DESIGNATED_CITIES = ["札幌市", "仙台市", "さいたま市", "千葉市",
    "横浜市", "川崎市", "相模原市", "新潟市", "静岡市", "浜松市",
    "名古屋市", "京都市", "大阪市", "堺市", "神戸市", "岡山市",
    "広島市", "北九州市", "福岡市", "熊本市"];
  var PREF_CAPITALS = {
    "北海道": "札幌市", "青森県": "青森市", "岩手県": "盛岡市",
    "宮城県": "仙台市", "秋田県": "秋田市", "山形県": "山形市",
    "福島県": "福島市", "茨城県": "水戸市", "栃木県": "宇都宮市",
    "群馬県": "前橋市", "埼玉県": "さいたま市", "千葉県": "千葉市",
    "神奈川県": "横浜市", "新潟県": "新潟市", "富山県": "富山市",
    "石川県": "金沢市", "福井県": "福井市", "山梨県": "甲府市",
    "長野県": "長野市", "岐阜県": "岐阜市", "静岡県": "静岡市",
    "愛知県": "名古屋市", "三重県": "津市", "滋賀県": "大津市",
    "京都府": "京都市", "大阪府": "大阪市", "兵庫県": "神戸市",
    "奈良県": "奈良市", "和歌山県": "和歌山市", "鳥取県": "鳥取市",
    "島根県": "松江市", "岡山県": "岡山市", "広島県": "広島市",
    "山口県": "山口市", "徳島県": "徳島市", "香川県": "高松市",
    "愛媛県": "松山市", "高知県": "高知市", "福岡県": "福岡市",
    "佐賀県": "佐賀市", "長崎県": "長崎市", "熊本県": "熊本市",
    "大分県": "大分市", "宮崎県": "宮崎市", "鹿児島県": "鹿児島市",
    "沖縄県": "那覇市"
  };
  function municipalityOf(st) {
    if (!st || !st.city) return null;
    var m = /^(.+?市).+区$/.exec(st.city);
    return m ? m[1] : st.city;
  }
  function isDesignatedCityStation(st) {
    if (!st || !st.city) return null;
    if (st.pref === "東京都" && /区$/.test(st.city) &&
        st.city.indexOf("市") < 0) return true; // 東京23区
    return DESIGNATED_CITIES.indexOf(municipalityOf(st)) >= 0;
  }
  function isCapitalCityStation(st) {
    if (!st || !st.city || !st.pref) return null;
    if (st.pref === "東京都") {
      return /区$/.test(st.city) && st.city.indexOf("市") < 0;
    }
    return municipalityOf(st) === PREF_CAPITALS[st.pref];
  }

  function lineDirect(seg, dest) {
    if (!seg.line_direct) return null;
    var v = seg.line_direct[dest];
    return v === undefined ? null : v;
  }

  /* 駅述語の選択肢ラベル。質問文は区間主語（「その2駅のうち、〜は
     ありますか？」）に寄せ、選択肢は述語の真偽で答える形に統一する
     （「両方ある」は不自然なため「両方そう／両方違う」）。 */
  var LABELS_STATION = { both: "両方そう", one: "片方だけそう", none: "両方違う" };

  /* 質問定義: answer(seg) は 2値なら true/false/null、駅述語なら 0/1/2/null。
     駅述語は answerLabels（both/one/none の表示文）を持つ。 */
  var QUESTIONS = [
    // 区間述語
    { id: "pref_cross", text: "都道府県境を跨ぐ区間ですか？", type: "segment", tier: "S", hardness: 2, family: "border",
      answer: function (s) { return s.pref_cross; } },
    { id: "city_cross", text: "市区町村の境を跨ぐ区間ですか？", note: "東京23区と政令指定都市の区の境も含みます", type: "segment", tier: "S", hardness: 3, family: "border",
      answer: function (s) { return s.city_cross; } },
    { id: "common_kanji", text: "その2駅の駅名に共通する漢字がありますか？", type: "segment", tier: "S", hardness: 1, family: "name",
      answer: function (s) { return s.common_kanji; } },
    { id: "name_contains", text: "その2駅のうち、片方の駅名がもう片方の駅名を含んでいますか？", type: "segment", tier: "S", hardness: 1, family: "name",
      answer: function (s) { return s.name_contains; } },
    { id: "parallel", text: "別の路線と並行する区間ですか？", note: "複々線の並行と、線路を共用する区間を含みます", type: "segment", tier: "S", hardness: 2, family: "parallel",
      answer: function (s) { return s.parallel; } },
    { id: "seaside", text: "車窓から海が見える区間ですか？", note: "晴れた日に車窓から海がはっきり見える場合です。海岸に近くても建物や防潮堤で見えない場合、運河・川・港の水路だけの場合は含みません", type: "segment", tier: "A", hardness: 1, unknownRate: 0.06, errorRate: 0.07, family: "seaside",
      answer: function (s) { return s.seaside; } },
    { id: "river", text: "川を渡る区間ですか？", note: "小さな川も含みます。地下で川の下をくぐる場合は含みません", type: "segment", tier: "S", hardness: 2, family: "geography",
      answer: function (s) { return s.river === undefined ? null : s.river; } },
    { id: "tunnel", text: "トンネルを通る区間ですか？", note: "地下鉄の地下区間は含みません", type: "segment", tier: "S", hardness: 2, family: "geography",
      answer: function (s) { return s.tunnel === undefined ? null : s.tunnel; } },
    { id: "level_crossing", text: "踏切を通過する区間ですか？", note: "路面電車では、道路と平面で交わる交差点も数えます", type: "segment", tier: "A", hardness: 3, family: "geography",
      answer: function (s) { return s.level_crossing === undefined ? null : s.level_crossing; } },
    { id: "single_track", text: "単線の区間ですか？", type: "segment", tier: "S", hardness: 2, family: "track",
      answer: function (s) { return s.single_track === undefined ? null : s.single_track; } },
    { id: "day_sparse", text: "日中は、20分に1本程度以下しか電車が来ない区間ですか？", note: "平日10〜15時頃、片方向で区間を通る定期旅客列車の目安です", type: "segment", tier: "B", hardness: 2, family: "frequency",
      answer: function (s) { return s.day_sparse === undefined ? null : s.day_sparse; } },
    // トポロジー・駅間隔（区間グラフから自動計算。computeTopology参照）
    { id: "dist_very_short", text: "駅と駅の間がとても短い区間ですか？", note: "目安は、駅同士の直線距離で500m以下です", type: "segment", tier: "S", hardness: 1, family: "distance_short",
      answer: function (s) { return s.dist_km == null ? null : s.dist_km <= 0.5; } },
    { id: "topo_overlap", text: "複数の系統・路線が重なって走る区間ですか？", note: "同じ2駅間を、別の系統・路線も走る場合です", type: "segment", tier: "A", hardness: 2, family: "topology",
      answer: function (s) { return s.topo_overlap === undefined ? null : s.topo_overlap; } },
    { id: "topo_near_terminus", text: "終点・始発駅から2区間以内の区間ですか？", note: "思い浮かべている路線の終点・始発駅から数えて、1つ目・2つ目の区間です", type: "segment", tier: "A", hardness: 2, family: "topology",
      answer: function (s) { return s.topo_near_terminus === undefined ? null : s.topo_near_terminus; } },
    // 条件付き解禁: 性格が濃厚になってから出す質問（unlock参照）。
    // 路面電車セット（併用軌道。判明分のみ値を持ち、他は不明）と
    // ローカル線セット（単線が濃厚なときの長い駅間）。
    { id: "tram_street", text: "道路の上を走る区間ですか？", note: "路面電車の併用軌道です", type: "segment", tier: "S", hardness: 1, family: "tram", defaultAmbiguity: 0.3,
      unlock: [{ id: "kind_tram", value: true, threshold: 0.6 }],
      answer: function (s) { return s.tram_street === undefined ? null : s.tram_street; } },
    { id: "dist_very_long", text: "駅と駅の間がとても長い区間ですか？", note: "目安は、駅同士の直線距離で5km以上です", type: "segment", tier: "S", hardness: 2, family: "distance_long",
      // 全国版では単線が不明な地方が多いため、駅間長め（2.5km以上。
      // 全国版の派生質問）でも解禁する。南関東版には無い質問だが
      // unlockAny の他条件で解禁できる
      unlockAny: [{ id: "single_track", value: true, threshold: 0.5 },
                  { id: "dist_long", value: true, threshold: 0.4 }],
      answer: function (s) { return s.dist_km == null ? null : s.dist_km >= 5; } },
    // 周囲施設・秘境感（OSMの施設・建物密度から推定。判明分のみ値を持ち、
    // 推定の割れやすさを defaultAmbiguity で受ける）
    { id: "near_school", text: "その2駅のうち、学校や大学がすぐ近くにある駅はありますか？", answerLabels: LABELS_STATION, note: "駅から徒歩数分ほど。幼稚園は除きます", type: "station", tier: "A", hardness: 2, family: "surroundings", defaultAmbiguity: 0.3,
      answer: function (s) { return stationCount(s, function (x) { return x.near_school; }); } },
    { id: "near_civic", text: "その2駅のうち、市役所・県庁がすぐ近くにある駅はありますか？", answerLabels: LABELS_STATION, note: "区役所・役場も含みます。駅から徒歩10分ほどの範囲です", type: "station", tier: "A", hardness: 2, family: "surroundings", defaultAmbiguity: 0.3,
      answer: function (s) { return stationCount(s, function (x) { return x.near_civic; }); } },
    { id: "near_hospital", text: "その2駅のうち、大きな病院がすぐ近くにある駅はありますか？", answerLabels: LABELS_STATION, note: "総合病院・大学病院など、入院設備のある病院が駅から600m以内にある場合です。小さな医院・クリニックは含みません", type: "station", tier: "A", hardness: 2, family: "surroundings", defaultAmbiguity: 0.3,
      answer: function (s) { return stationCount(s, function (x) { return x.near_hospital; }); } },
    { id: "near_landmark", text: "その2駅のうち、城・神社・大きな公園・アーケード商店街に面している駅はありますか？", answerLabels: LABELS_STATION, note: "駅のすぐ近くにある場合です", type: "station", tier: "A", hardness: 2, family: "surroundings", defaultAmbiguity: 0.35,
      answer: function (s) { return stationCount(s, function (x) { return x.near_landmark; }); } },
    { id: "near_office", text: "その2駅のうち、オフィス街にある駅はありますか？", answerLabels: LABELS_STATION, note: "駅の周りにオフィスビルが集まっている場合です", type: "station", tier: "A", hardness: 2, family: "surroundings", defaultAmbiguity: 0.35,
      answer: function (s) { return stationCount(s, function (x) { return x.near_office; }); } },
    { id: "near_entertainment", text: "その2駅のうち、繁華街にある駅はありますか？", answerLabels: LABELS_STATION, note: "駅の周りに飲食店・劇場・映画館などが集まっている場合です", type: "station", tier: "A", hardness: 2, family: "surroundings", defaultAmbiguity: 0.35,
      answer: function (s) { return stationCount(s, function (x) { return x.near_entertainment; }); } },
    { id: "near_tourist", text: "その2駅のうち、観光地の近くにある駅はありますか？", answerLabels: LABELS_STATION, note: "観光スポット・博物館などが駅から徒歩数分の範囲にある場合です", type: "station", tier: "A", hardness: 2, family: "surroundings", defaultAmbiguity: 0.4,
      answer: function (s) { return stationCount(s, function (x) { return x.near_tourist; }); } },
    { id: "secluded", text: "その2駅のうち、周囲に民家や建物がほとんどない駅はありますか？", answerLabels: LABELS_STATION, note: "駅を出ても家や店がほとんど見当たらない場合です", type: "station", tier: "S", hardness: 2, family: "surroundings", defaultAmbiguity: 0.45,
      // 全国版では単線・日中頻度が不明な地方が多いため、駅間長め
      // （全国版の派生質問）でも解禁する。南関東版には無い質問だが
      // unlockAny の他条件で解禁できる
      unlockAny: [{ id: "day_sparse", value: true, threshold: 0.4 },
                  { id: "single_track", value: true, threshold: 0.5 },
                  { id: "dist_long", value: true, threshold: 0.4 }],
      answer: function (s) { return stationCount(s, function (x) { return x.secluded; }); } },
    { id: "valley_river", text: "川や谷に沿って走る区間ですか？", note: "しばらく川沿い・谷沿いを走る場合です。川を渡るだけの場合は含みません", type: "segment", tier: "S", hardness: 2, family: "surroundings", defaultAmbiguity: 0.4,
      unlockAny: [{ id: "single_track", value: true, threshold: 0.4 },
                  { id: "dist_long", value: true, threshold: 0.4 }],
      answer: function (s) { return s.valley_river === undefined ? null : s.valley_river; } },
    // 駅述語（3値）
    { id: "transfer", text: "その2駅のうち、乗り換えができる駅はありますか？", answerLabels: LABELS_STATION, note: "駅名が違っても、公式に乗り換え案内されている駅を含みます", type: "station", tier: "A", hardness: 2, family: "transfer",
      answer: function (s) { return stationCount(s, function (x) { return x.transfer; }); } },
    { id: "same_company_transfer", text: "その2駅のうち、その路線と同じ会社の別の路線に乗り換えができる駅はありますか？", answerLabels: LABELS_STATION, type: "station", tier: "A", hardness: 2, family: "transfer",
      answer: function (s) { return stationCount(s, function (x) { return x.same_company_transfer; }); } },
    { id: "other_company_transfer", text: "その2駅のうち、その路線とは別の会社の路線に乗り換えができる駅はありますか？", answerLabels: LABELS_STATION, type: "station", tier: "A", hardness: 2, family: "transfer",
      answer: function (s) { return stationCount(s, function (x) { return x.other_company_transfer; }); } },
    { id: "underground", text: "その2駅のうち、その路線のホームが地下にある駅はありますか？", answerLabels: LABELS_STATION, type: "station", tier: "A", hardness: 1, family: "underground",
      answer: function (s) { return stationCount(s, function (x) { return x.underground; }); } },
    { id: "terminus", text: "その2駅の中に、その路線の終点・始発駅はありますか？", answerLabels: LABELS_STATION, note: "支線では、支線の端の駅も含みます", type: "station", tier: "A", hardness: 2, family: "terminus",
      answer: function (s) { return stationCount(s, function (x) { return x.terminus; }); } },
    { id: "fastest_stop", text: "その2駅に、最速達列車が少しでも止まりますか？", answerLabels: LABELS_STATION, note: "特急・急行・快速などのうち最も速い定期列車です。有料特急は除きます。その路線に速達列車がない場合は「両方違う」と答えてください", type: "station", tier: "B", hardness: 2, family: "stopping",
      answer: function (s) { return stationCount(s, function (x) { return x.fastest_stop; }); } },
    { id: "express_stop", text: "その2駅に、速達列車が少しでも止まりますか？", answerLabels: LABELS_STATION, note: "特急・急行・快速など、各駅停車・普通より速い列車です。その路線に速達列車がない場合は「両方違う」と答えてください", type: "station", tier: "B", hardness: 2, family: "stopping",
      answer: function (s) { return stationCount(s, function (x) { return x.express_stop; }); } },
    { id: "passing", text: "その2駅を、その路線の定期旅客列車が通過することはありますか？", answerLabels: LABELS_STATION, note: "貨物列車・回送列車は除きます", type: "station", tier: "B", hardness: 2, family: "stopping",
      answer: function (s) { return stationCount(s, function (x) { return x.passing; }); } },
    { id: "direct_ikebukuro", text: "その区間から、その路線を使って池袋駅まで乗り換えなしで行けますか？", note: "平日の定期列車のみ", type: "segment", scope: "line", tier: "B", hardness: 2, family: "direct",
      answer: function (s) { return lineDirect(s, "池袋"); } },
    { id: "direct_shinjuku", text: "その区間から、その路線を使って新宿駅まで乗り換えなしで行けますか？", note: "平日の定期列車のみ。「西武新宿」も含みます。「新宿三丁目」「新宿西口」は含みません", type: "segment", scope: "line", tier: "B", hardness: 2, family: "direct",
      answer: function (s) { return lineDirect(s, "新宿"); } },
    { id: "direct_tokyo", text: "その区間から、その路線を使って東京駅まで乗り換えなしで行けますか？", note: "平日の定期列車のみ", type: "segment", scope: "line", tier: "B", hardness: 2, family: "direct",
      answer: function (s) { return lineDirect(s, "東京"); } },
    { id: "direct_yokohama", text: "その区間から、その路線を使って横浜駅まで乗り換えなしで行けますか？", note: "平日の定期列車のみ", type: "segment", scope: "line", tier: "B", hardness: 2, family: "direct",
      answer: function (s) { return lineDirect(s, "横浜"); } },
    { id: "direct_omiya", text: "その区間から、その路線を使って大宮駅まで乗り換えなしで行けますか？", note: "平日の定期列車のみ", type: "segment", scope: "line", tier: "B", hardness: 2, family: "direct",
      answer: function (s) { return lineDirect(s, "大宮"); } },
    { id: "direct_chiba", text: "その区間から、その路線を使って千葉駅まで乗り換えなしで行けますか？", note: "平日の定期列車のみ。「京成千葉」も含みます", type: "segment", scope: "line", tier: "B", hardness: 2, family: "direct",
      answer: function (s) { return lineDirect(s, "千葉"); } },
    { id: "direct_haneda", text: "その区間から、その路線を使って羽田空港駅まで乗り換えなしで行けますか？", note: "平日の定期列車のみ。「羽田空港第1・第2ターミナル」「羽田空港第3ターミナル」も含みます", type: "segment", scope: "line", tier: "B", hardness: 2, family: "direct",
      answer: function (s) { return lineDirect(s, "羽田空港"); } },
    { id: "direct_narita", text: "その区間から、その路線を使って成田空港駅まで乗り換えなしで行けますか？", note: "平日の定期列車のみ。「空港第2ビル」も含みます", type: "segment", scope: "line", tier: "B", hardness: 2, family: "direct",
      answer: function (s) { return lineDirect(s, "成田空港"); } },
    { id: "name_len4", text: "その2駅のうち、駅名が4文字以上の駅はありますか？", answerLabels: LABELS_STATION, type: "station", tier: "S", hardness: 1, family: "name",
      answer: function (s) { return stationCount(s, function (x) { return x.name_len >= 4; }); } },
    { id: "name_len2", text: "その2駅のうち、駅名が2文字以下の駅はありますか？", answerLabels: LABELS_STATION, type: "station", tier: "S", hardness: 1, family: "name",
      answer: function (s) { return stationCount(s, function (x) { return x.name_len <= 2; }); } },
    { id: "has_shin", text: "その2駅のうち、駅名が『新』で始まる駅はありますか？", answerLabels: LABELS_STATION, type: "station", tier: "S", hardness: 1, family: "name",
      answer: function (s) { return stationCount(s, function (x) { return x.has_shin; }); } },
    { id: "has_direction", text: "その2駅のうち、駅名に『東』『西』『南』『北』が入っている駅はありますか？", answerLabels: LABELS_STATION, type: "station", tier: "S", hardness: 1, family: "name",
      answer: function (s) { return stationCount(s, function (x) { return x.has_direction; }); } },
    { id: "has_kana", text: "その2駅のうち、駅名にひらがな・カタカナが入っている駅はありますか？", note: "『ヶ』『ヵ』もカタカナとして数えます。『々』は数えません", answerLabels: LABELS_STATION, type: "station", tier: "S", hardness: 1, family: "name",
      answer: function (s) { return stationCount(s, function (x) { return x.has_kana; }); } },
    // 路線述語
    { id: "kind_shinkansen", text: "新幹線の区間ですか？", type: "line", tier: "S", hardness: 1, family: "kind",
      answer: function (s) { return s.kind === "shinkansen"; } },
    { id: "kind_subway", text: "地下鉄の区間ですか？", type: "line", tier: "S", hardness: 1, family: "kind",
      answer: function (s) { return s.kind === "subway"; } },
    { id: "kind_mono_new", text: "モノレールや新交通システムの区間ですか？", type: "line", tier: "S", hardness: 1, family: "kind",
      answer: function (s) { return s.kind === "monorail" || s.kind === "newtransit"; } },
    { id: "kind_tram", text: "路面電車の区間ですか？", type: "line", tier: "S", hardness: 1, family: "kind",
      answer: function (s) { return s.kind === "tram"; } },
    { id: "circular", text: "環状線の区間ですか？", type: "line", tier: "S", hardness: 2, family: "kind",
      answer: function (s) { return s.circular; } },
    { id: "yamanote_terminus", text: "山手線の駅を起点または終点とする路線ですか？", type: "line", tier: "A", hardness: 2, family: "network",
      answer: function (s) { return s.yamanote_terminus; } },
    { id: "line_long", text: "駅数の多い路線ですか？", note: "おおむね30駅以上、路線全体の駅数です。支線は支線の駅数で数えます", type: "line", tier: "A", hardness: 2, family: "line_size",
      answer: function (s) { return s.line_station_count == null ? null : s.line_station_count >= 30; } },
    { id: "line_short", text: "駅数の少ない路線ですか？", note: "おおむね10駅以下、路線全体の駅数です。支線は支線の駅数で数えます", type: "line", tier: "A", hardness: 2, family: "line_size",
      answer: function (s) { return s.line_station_count == null ? null : s.line_station_count <= 10; } },

    { id: "has_mae", text: "その2駅のうち、駅名が『前』で終わる駅はありますか？", answerLabels: LABELS_STATION, type: "station", tier: "S", hardness: 1, family: "name",
      answer: function (s) { return stationCount(s, function (x) { return x.has_mae; }); } },
    { id: "name_len3", text: "その2駅のうち、駅名が3文字の駅はありますか？", answerLabels: LABELS_STATION, type: "station", tier: "S", hardness: 1, family: "name",
      answer: function (s) { return stationCount(s, function (x) { return x.name_len === 3; }); } },
    { id: "transfer_many", text: "その2駅のうち、3路線以上が乗り入れる駅はありますか？", answerLabels: LABELS_STATION, note: "一般的な路線名で数えます。湘南新宿ライン等の直通系統名は数えません。駅名が違っても、公式に乗り換え案内されている駅を含みます", type: "station", tier: "A", hardness: 2, family: "transfer",
      answer: function (s) { return stationCount(s, function (x) { return x.transfer_lines >= 3; }); } },
    { id: "line_honsen", text: "路線名に「本線」が入っていますか？", type: "line", tier: "S", hardness: 1, family: "line_name",
      answer: function (s) { return (s.line_attr_name || s.line).indexOf("本線") >= 0; } },
    { id: "line_kana", text: "路線名にカタカナが入っていますか？", type: "line", tier: "S", hardness: 1, family: "line_name",
      answer: function (s) { return /[ァ-ヶー]/.test(s.line_attr_name || s.line); } },
    { id: "line_mid", text: "駅数が20駅以上の路線ですか？", note: "路線全体の駅数です。支線は支線の駅数で数えます", type: "line", tier: "A", hardness: 2, family: "line_size",
      answer: function (s) { return s.line_station_count == null ? null : s.line_station_count >= 20; } },
    // 事業者カテゴリ（ラベル寄り: 序盤のみ・1回まで）
    { id: "cat_jr", text: "JRの区間ですか？", type: "line", tier: "A", hardness: 1, family: "category", labelish: true,
      answer: function (s) { return s.category === "JR"; } },
    { id: "cat_major", text: "大手私鉄の区間ですか？", note: "東武・西武・京成・京王・小田急・東急・京急・相鉄・東京メトロ", type: "line", tier: "A", hardness: 1, family: "category", labelish: true,
      answer: function (s) { return s.category === "大手私鉄"; } },
    { id: "cat_public", text: "公営鉄道の区間ですか？", note: "都営・市営など", type: "line", tier: "A", hardness: 1, family: "category", labelish: true,
      answer: function (s) { return s.category === "公営"; } },
    // ラインカラー（値がある路線のみ。無い路線は不明として扱う）
    { id: "color_green", text: "ラインカラーは緑系ですか？", type: "line", tier: "A", hardness: 1, family: "color",
      answer: function (s) { return s.line_color_family ? s.line_color_family === "緑" : null; } },
    { id: "color_warm", text: "ラインカラーは暖色系ですか？", note: "赤・橙・黄・ピンク系", type: "line", tier: "A", hardness: 1, family: "color",
      answer: function (s) {
        if (!s.line_color_family) return null;
        return ["赤", "オレンジ・茶", "黄", "ピンク"].indexOf(s.line_color_family) >= 0;
      } },
    { id: "color_blue", text: "ラインカラーは青系ですか？", type: "line", tier: "A", hardness: 1, family: "color",
      answer: function (s) {
        if (!s.line_color_family) return null;
        return ["青", "水色・青緑"].indexOf(s.line_color_family) >= 0;
      } },
    { id: "numbering_2", text: "駅ナンバリングの英字は2文字ですか？", type: "line", tier: "A", hardness: 3, family: "numbering",
      answer: function (s) {
        return s.numbering_letters === null || s.numbering_letters === undefined
          ? null : s.numbering_letters === 2;
      } },
    { id: "numbering_1", text: "駅ナンバリングの英字は1文字ですか？", type: "line", tier: "A", hardness: 3, family: "numbering",
      answer: function (s) {
        return s.numbering_letters === null || s.numbering_letters === undefined
          ? null : s.numbering_letters === 1;
      } },
    { id: "numbering_round", text: "駅ナンバリングの記号は丸い形ですか？", type: "line", tier: "A", hardness: 3, family: "numbering",
      answer: function (s) {
        return s.numbering_round === null || s.numbering_round === undefined
          ? null : s.numbering_round;
      } },
    { id: "cars_10plus", text: "10両編成以上の列車が走る路線ですか？", type: "line", tier: "A", hardness: 3, family: "cars",
      answer: function (s) {
        return s.max_cars === null || s.max_cars === undefined
          ? null : s.max_cars >= 10;
      } },
    { id: "cars_6minus", text: "6両以下の列車しか走らない路線ですか？", type: "line", tier: "A", hardness: 3, family: "cars",
      answer: function (s) {
        return s.max_cars === null || s.max_cars === undefined
          ? null : s.max_cars <= 6;
      } },
    // 都市規模・新幹線停車駅（地方名を聞かずに全国を割る質問。
    // city/pref と新幹線駅グループから自動計算する）
    { id: "designated_city", text: "その2駅のうち、政令指定都市（または東京23区）の中にある駅はありますか？", answerLabels: LABELS_STATION, note: "政令指定都市は札幌・仙台・さいたま・千葉・横浜・川崎・相模原・新潟・静岡・浜松・名古屋・京都・大阪・堺・神戸・岡山・広島・北九州・福岡・熊本の20市です", type: "station", tier: "S", hardness: 2, family: "city_scale",
      answer: function (s) { return stationCount(s, isDesignatedCityStation); } },
    { id: "capital_city", text: "その2駅のうち、県庁所在地の市内にある駅はありますか？", answerLabels: LABELS_STATION, note: "東京23区も含みます", type: "station", tier: "S", hardness: 2, family: "city_scale",
      answer: function (s) { return stationCount(s, isCapitalCityStation); } },
    { id: "shinkansen_stop", text: "その2駅のうち、新幹線の停まる駅はありますか？", answerLabels: LABELS_STATION, note: "駅名が違っても、公式に乗り換え案内されている駅を含みます", type: "station", tier: "S", hardness: 1, family: "shinkansen_stop",
      answer: function (s) { return stationCount(s, function (x) { return x.shinkansen_stop; }); } },
    // 電化・交流電化・標準軌・第三セクター（路線単位の性格質問。
    // 交流電化は電化が濃厚になってから解禁する）
    { id: "electrified", text: "電化されている区間ですか？", note: "架線や第三軌条がある区間です", type: "segment", tier: "S", hardness: 2, family: "electrified",
      answer: function (s) { return s.electrified === undefined ? null : s.electrified; } },
    // 南関東では交流電化は新幹線のみ（17区間）で新幹線質問と重複する
    // ため全国版のみ（nationalOnly）
    { id: "ac_electrified", text: "交流電化の区間ですか？", note: "架線が交流の区間です。直流電化・非電化は「いいえ」です", type: "line", tier: "S", hardness: 3, family: "electrified", nationalOnly: true,
      unlock: [{ id: "electrified", value: true, threshold: 0.5 }],
      answer: function (s) { return s.ac_electrified === undefined ? null : s.ac_electrified; } },
    { id: "standard_gauge", text: "線路の幅が標準軌（1,435mm）ですか？", note: "新幹線・近鉄・阪急・阪神・京急・京成・一部の地下鉄などが標準軌です。モノレール・新交通は「いいえ」です", type: "line", tier: "S", hardness: 3, family: "gauge",
      answer: function (s) { return s.standard_gauge === undefined ? null : s.standard_gauge; } },
    { id: "cat_third_sector", text: "第三セクターの路線ですか？", note: "自治体などが出資する鉄道会社です", type: "line", tier: "A", hardness: 2, family: "category", labelish: true,
      answer: function (s) { return s.third_sector === undefined ? null : s.third_sector; } },
    // ウイニングラン用: 当てはまる区間が少ない質問。終盤でのみ選ばれる
    // （questionScore の winning ゲート参照）。family を揃えて連発を抑える。
    { id: "win_pref_river", text: "都道府県境と川を両方跨ぐ区間ですか？", type: "segment", tier: "S", hardness: 2, family: "winning", winning: true,
      answer: function (s) {
        return s.river === null || s.river === undefined
          ? null : !!(s.pref_cross && s.river);
      } },
    { id: "win_underground_parallel", text: "地下で別の路線と並行する区間ですか？", type: "segment", tier: "A", hardness: 2, family: "winning", winning: true,
      answer: function (s) {
        var both = bothAnd(s, function (x) { return x.underground; });
        return both === null ? null : !!(s.parallel && both);
      } },
    // 3路線以上（transfer_many）と種別を揃え、2駅述語（両方／片方／
    // 両方違う）にする。両方とも4路線以上の区間は「両方そう」。
    { id: "win_both_transfer4", text: "その2駅のうち、4路線以上が乗り入れる駅はありますか？", answerLabels: LABELS_STATION, note: "一般的な路線名で数えます。湘南新宿ライン等の直通系統名は数えません", type: "station", tier: "A", hardness: 2, family: "winning", winning: true,
      answer: function (s) {
        return stationCount(s, function (x) { return x.transfer_lines >= 4; });
      } },
    { id: "win_animal_name", text: "駅名に動物の名前が入っていますか？", type: "segment", tier: "S", hardness: 1, family: "winning", winning: true,
      // 動物漢字は機械的な漢字一致。馬・牛・熊・猪・象等の地名漢字も、
      // 竜・龍・鳳・狛・猊の架空生物も含める（2026-12-25 ユーザー意向）。
      // 干支文字（辰・申・巳・卯）は動物名と紛らわしいため入れない。
      answer: function (s) { return nameHasAny(s, "猿鳥鹿亀鶴鷺鴨犬虎鮫鷹鳩烏鵜鷲鶯燕雀雁鴻鵠鵯鴫鶏魚鮎鯉鯖鱒鯰鯨蛸蟹蛇蟇鰐蚕蛍螢蚊鰍鰺狐狸鼠兎馬牛熊猪象犀隼虫貝駒鵡鰭竜龍鳳狛猊"); } },
    { id: "win_color_name", text: "駅名に色の名前が入っていますか？", type: "segment", tier: "S", hardness: 1, family: "winning", winning: true,
      // 色と解釈しうる漢字が入っていれば機械的に「はい」。
      // 銀座の「銀」・金町の「金」・三軒茶屋の「茶」・桜ヶ丘の「桜」も
      // 数える（意味の例外は作らない。2026-12-25 ユーザー意向で
      // 金・茶・桜等を含む案Eを採用し、黄金・金光の例外は撤廃）。
      answer: function (s) { return nameHasAny(s, "白黒赤青緑紫桃黄銀碧藍茶桜金"); } },
    // 富士山が見えるかは判定精度が低いため質問化しない（2026-12-24）
    { id: "win_seaside_river", text: "車窓から海が見えて、川も渡る区間ですか？", type: "segment", tier: "A", hardness: 2, family: "winning", winning: true,
      answer: function (s) {
        return s.river === null || s.river === undefined
          ? null : !!(s.seaside && s.river);
      } },
    { id: "win_single_tunnel", text: "単線でトンネルを通る区間ですか？", type: "segment", tier: "S", hardness: 2, family: "winning", winning: true,
      answer: function (s) {
        if (s.single_track === null || s.single_track === undefined ||
            s.tunnel === null || s.tunnel === undefined) return null;
        return !!(s.single_track && s.tunnel);
      } },
    { id: "win_recent_opening", text: "この区間には、2016年以降に開業した駅や路線が含まれますか？", note: "新線・延伸・新駅設置が対象です", type: "segment", tier: "A", hardness: 2, family: "winning", winning: true,
      answer: function (s) {
        return s.recent_opening === undefined ? null : s.recent_opening;
      } }
  ];

  var BINARY_ANSWERS = ["yes", "probably_yes", "unknown", "probably_no", "no"];
  var STATION_ANSWERS = ["both", "one", "none", "unknown"];

  /* P(回答 | 真の値) 。2値では「たぶん」の対数尤度比がはっきりした回答の半分程度になる。 */
  function binaryLikelihood(question, value) {
    var t = answerRates(question), u = t.unknown, w = t.error, c = 1 - u - w;
    var yesSide = { yes: c * 0.8, probably_yes: c * 0.2, unknown: u, probably_no: w * 0.7, no: w * 0.3 };
    if (value === true) return yesSide;
    if (value === false) {
      return { yes: yesSide.no, probably_yes: yesSide.probably_no, unknown: u,
               probably_no: yesSide.probably_yes, no: yesSide.yes };
    }
    var noSide = binaryLikelihood(question, false), out = {};
    BINARY_ANSWERS.forEach(function (a) { out[a] = (yesSide[a] + noSide[a]) / 2; });
    return out;
  }

  function stationLikelihood(question, value) {
    var t = answerRates(question), u = t.unknown;
    if (value === null || value === undefined) {
      var out = { both: 0, one: 0, none: 0, unknown: 0 };
      [0, 1, 2].forEach(function (v) {
        var l = stationLikelihood(question, v);
        STATION_ANSWERS.forEach(function (a) { out[a] += l[a] / 3; });
      });
      return out;
    }
    var names = ["none", "one", "both"];
    var rest = 1 - u, correct = rest * (1 - t.error), err = rest * t.error;
    var res = { both: 0, one: 0, none: 0, unknown: u };
    res[names[value]] = correct;
    [0, 1, 2].forEach(function (v) {
      if (v === value) return;
      res[names[v]] = err * (Math.abs(v - value) === 1 ? 2 / 3 : 1 / 3) *
        (value === 1 ? 1.5 : 1); // 中央値の誤りは両隣へ等分（合計は err に正規化される）
    });
    var sum = res.both + res.one + res.none;
    ["both", "one", "none"].forEach(function (a) { res[a] = res[a] / sum * rest; });
    return res;
  }

  /* 曖昧さ（0〜1）: 答えが割れやすい区間×質問では、尤度を
     「値が不明な場合の分布」に曖昧さの分だけ寄せる。曖昧さ1では
     真の値によらず同じ分布になり、どちらの答えでも候補は減らない。
     データは区間の ambiguity: {質問id: 0〜1}（疎な辞書）。 */
  /* 曖昧さのベース分は区間ごとに書き出さず、コード側ルールで持つ
     （データ容量対策。個別値は例外だけを0.1刻みで持つ）。
     - 質問既定（周囲施設系などの推定ベース質問）
     - 大きな病院ありの区間は0.45（規模の線引きで割れる）
     - 駅間距離の閾値近傍（直線距離と営業キロのずれ）
     - 副駅名・中黒・ヶを含む駅名の文字数・かな判定
     - 系統重複区間の系統依存質問0.3（topo_overlap）
     - OSM空間判定で埋めた区間（spatial_estimated）の
       並行・川・トンネル・踏切のベース値（値の向き別） */
  var SYSTEM_DEPENDENT_QIDS = {
    terminus: true, same_company_transfer: true,
    other_company_transfer: true, line_long: true, line_short: true,
    line_mid: true, line_honsen: true, line_kana: true,
    color_green: true, color_warm: true, color_blue: true,
    numbering_1: true, numbering_2: true, numbering_round: true,
    cars_10plus: true, cars_6minus: true
  };
  var SPATIAL_BASE_AMBIGUITY = {
    // [いいえの場合, はいの場合]
    parallel: [0.1, 0.3], river: [0.1, 0.2],
    tunnel: [0.1, 0.1], level_crossing: [0.1, 0.1]
  };
  var DISTANCE_AMBIGUITY = {
    dist_long: [2.5, 0.4], dist_short: [0.8, 0.25],
    dist_very_long: [5.0, 0.6], dist_very_short: [0.5, 0.12]
  };
  var DIRECT_NEAR_AMBIGUITY = {
    "東京メトロ有楽町線": { direct_ikebukuro: 0.3, direct_tokyo: 0.3 },
    "東京メトロ千代田線": { direct_tokyo: 0.3 },
    "東京メトロ半蔵門線": { direct_tokyo: 0.3 },
    "東京メトロ東西線": { direct_tokyo: 0.3 },
    "都営三田線": { direct_tokyo: 0.3 },
    "東京メトロ日比谷線": { direct_tokyo: 0.3 },
    "西武有楽町線": { direct_tokyo: 0.3 },
    "東武東上線": { direct_tokyo: 0.3 },
    "JR京葉線": { direct_chiba: 0.3 },
    "芝山鉄道線": { direct_narita: 0.3 }
  };
  function ruleAmbiguity(seg, questionId, question) {
    var base = question && typeof question.defaultAmbiguity === "number"
      ? question.defaultAmbiguity : 0;
    if (!seg) return base;
    if (questionId === "near_hospital" &&
        (seg.a.near_hospital || seg.b.near_hospital)) {
      base = Math.max(base, 0.45);
    }
    var distSpec = DISTANCE_AMBIGUITY[questionId];
    if (distSpec && seg.dist_km != null) {
      var gap = Math.abs(seg.dist_km - distSpec[0]);
      if (gap < distSpec[1]) {
        var v = 0.5 * (1 - gap / distSpec[1]);
        if (v > 0.02) base = Math.max(base, v);
      }
    }
    if (questionId === "name_len2" || questionId === "name_len3" ||
        questionId === "name_len4" || questionId === "has_kana") {
      [seg.a.name, seg.b.name].forEach(function (name) {
        if (questionId !== "has_kana" && /[〈（(・]/.test(name)) {
          base = Math.max(base, 0.4);
        }
        if (questionId === "has_kana" && /[ヶヵ]/.test(name)) {
          base = Math.max(base, 0.4);
        }
      });
    }
    if (seg.topo_overlap && SYSTEM_DEPENDENT_QIDS[questionId]) {
      base = Math.max(base, 0.3);
    }
    // 1,372mm（馬車軌）: 標準軌ではないが「JR在来線より広い」ため
    // 誤って「はい」と答えられやすい。注釈には書かず曖昧さで受ける
    // （2026-12-26 Gemini意見書）。
    if (questionId === "standard_gauge" &&
        (seg.company === "京王電鉄" ||
         seg.line === "都営新宿線" || seg.line === "東急世田谷線" ||
         seg.line === "東京さくらトラム（都電荒川線）" ||
         (seg.line || "").indexOf("函館市電") === 0)) {
      base = Math.max(base, 0.3);
    }
    // 直通先の近接別駅（東池袋・大手町・有楽町・千葉みなと・東成田等）
    // まで行けるが目的地駅には行かない路線。注釈の「含みません」
    // 列挙はやめ、曖昧さで受ける（2026-12-26 Gemini意見書）。
    var nearDirect = DIRECT_NEAR_AMBIGUITY[seg.line];
    if (nearDirect && nearDirect[questionId]) {
      base = Math.max(base, nearDirect[questionId]);
    }
    var spatialBase = SPATIAL_BASE_AMBIGUITY[questionId];
    if (spatialBase && seg.spatial_estimated &&
        seg[questionId] !== null && seg[questionId] !== undefined) {
      base = Math.max(base, spatialBase[seg[questionId] ? 1 : 0]);
    }
    return base;
  }
  function ambiguityOf(seg, questionId, question) {
    var a = seg && seg.ambiguity ? seg.ambiguity[questionId] : undefined;
    if (typeof a !== "number" || !(a > 0)) a = 0;
    a = Math.max(a, ruleAmbiguity(seg, questionId, question));
    return a > 1 ? 1 : a;
  }
  /* 尤度は質問×真の値×曖昧さで決まる決定的な値なのでキャッシュする
     （質問選択で同じ組み合わせを何度も計算しない。戻り値は読み取り専用
     として扱うこと）。結果はキャッシュなしと完全に同じ。 */
  var likelihoodCache = new WeakMap(); // question -> Map(key -> 分布)
  function likelihood(question, value, ambiguity) {
    var byKey = likelihoodCache.get(question);
    if (!byKey) {
      byKey = new Map();
      likelihoodCache.set(question, byKey);
    }
    var rates = answerRates(question);
    var key = String(value) + "|" + (ambiguity || 0) + "|" +
      rates.unknown + "|" + rates.error;
    var cached = byKey.get(key);
    if (cached) return cached;
    var base = question.type === "station"
      ? stationLikelihood(question, value)
      : binaryLikelihood(question, value);
    var out = base;
    if (ambiguity) {
      var flat = question.type === "station"
        ? stationLikelihood(question, null)
        : binaryLikelihood(question, null);
      out = {};
      answerOptions(question).forEach(function (ans) {
        out[ans] = (1 - ambiguity) * base[ans] + ambiguity * flat[ans];
      });
    }
    byKey.set(key, out);
    return out;
  }
  function answerOptions(question) {
    return question.type === "station" ? STATION_ANSWERS : BINARY_ANSWERS;
  }

  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* 駅ペアの同一性: 駅グループ（異名乗り換えを含む）の順不同ペア。
     候補データは系統ごとに残すが、回答判定は駅ペア一致で正解とする
     （系統名違いで回答回数を消費させない）。
     ただし両駅が同じ乗換グループに属する区間（例: 小伝馬町―人形町と
     人形町―茅場町はどちらも馬喰町周辺グループ同士）では、グループの
     ペアだけでは物理的に別の区間まで同一視してしまう。その場合は
     駅名の順不同ペアで比較する。 */
  var stationPairKeyCache = new WeakMap(); // segment -> key
  function stationPairKey(seg) {
    var cached = stationPairKeyCache.get(seg);
    if (cached !== undefined) return cached;
    var key;
    if (seg.a.group === seg.b.group) {
      key = seg.a.name < seg.b.name
        ? "name:" + seg.a.group + "|" + seg.a.name + "|" + seg.b.name
        : "name:" + seg.a.group + "|" + seg.b.name + "|" + seg.a.name;
    } else {
      var ga = String(seg.a.group), gb = String(seg.b.group);
      key = ga < gb ? "group:" + ga + "|" + gb
                    : "group:" + gb + "|" + ga;
    }
    stationPairKeyCache.set(seg, key);
    return key;
  }
  function sameStationPair(a, b) {
    return stationPairKey(a) === stationPairKey(b);
  }
  /* 2区間が駅（乗換グループ）を1つでも共有するか。
     回答フィードバック「1駅だけ合っている／どちらも違う」の判定単位で、
     シミュレーション側のフィードバック生成とも揃える。 */
  function sharesStationGroup(a, b) {
    return a.a.group === b.a.group || a.a.group === b.b.group ||
           a.b.group === b.a.group || a.b.group === b.b.group;
  }
  function pairSegments(segments, seg) {
    return segments.filter(function (s) { return sameStationPair(s, seg); });
  }
  /* 回答提示用ラベル。同じ駅ペアの他系統があれば併記する。
     例: 西大井 ― 武蔵小杉（JR横須賀線／JR湘南新宿ライン／相鉄・JR直通線） */
  function guessLabel(segments, seg) {
    var pair = pairSegments(segments, seg);
    var lines = [seg.line];
    pair.forEach(function (s) {
      if (lines.indexOf(s.line) < 0) lines.push(s.line);
    });
    if (lines.length === 1) {
      return seg.line + " " + seg.a.name + " ― " + seg.b.name;
    }
    return seg.a.name + " ― " + seg.b.name + "（" + lines.join("／") + "）";
  }


  /* トポロジー属性を区間グラフから自動計算して区間オブジェクトに付ける。
     - topo_overlap: 同じ駅ペアを複数系統・路線が走るか
     - topo_near_terminus: その路線の終点・始発駅から2区間以内か
       （終点フラグのある駅を起点に、同じ路線の区間グラフで距離を測る。
        範囲外へ延びる路線では、範囲内の終点だけが起点になる。
        区間の序数は「近い側の端駅までの距離＋1」なので、終点から
        1つ目・2つ目の区間は端駅距離0・1、3つ目の区間は端駅距離2で
        対象外になる。端駅距離2まで入れると3つ目の区間まで真になり、
        「2区間以内」の読みとずれる）
     全国版のように値行列を外で事前計算する場合は、行列を作る前に
     この関数を呼ぶこと（Gameコンストラクタでも呼ぶが、渡された行列は
     作り直さない）。
     同じ配列への再計算は省略する（シミュレーションでゲームごとに
     呼ばれると重いため）。区間データは不変として扱うので、内容を
     変えた場合は新しい配列（slice等）で呼ぶこと。 */
  var topologyDone = new WeakSet();
  /* 同じ駅ペアの区間データが1系統分しかなくても、別系統の列車が
     直通して走る区間は「複数の系統・路線が重なる」と答えるのが自然な
     ため、手作業で上書きする。キーは 路線名|駅名|駅名（駅名順不同）。
     - 東神奈川―横浜: 京浜東北線の区間だが横浜線の列車も直通する */
  var TOPO_OVERLAP_OVERRIDES = {
    "JR京浜東北線|東神奈川|横浜": true
  };
  /* 逆に、同じ駅ペアの区間データが複数系統分あっても、路線としては
     1本と考えるのが自然な区間は重なりなしとする。
     - 羽沢横浜国大―西谷: 相鉄新横浜線の区間で、JR直通・東急直通は
       その線路を走る直通運転。系統名の重なりとは数えない
       （割れは曖昧さで受ける） */
  var TOPO_OVERLAP_FALSE_OVERRIDES = {
    "相鉄新横浜線|羽沢横浜国大|西谷": true,
    "相鉄・JR直通線|羽沢横浜国大|西谷": true
  };
  function computeTopology(segments) {
    if (topologyDone.has(segments)) return segments;
    var pairCount = {};
    segments.forEach(function (s) {
      var k = stationPairKey(s);
      pairCount[k] = (pairCount[k] || 0) + 1;
    });
    var adj = {}, termini = [];
    function nodeKey(seg, side) { return seg.line + "\u0001" + seg[side].name; }
    segments.forEach(function (s) {
      var a = nodeKey(s, "a"), b = nodeKey(s, "b");
      (adj[a] = adj[a] || []).push(b);
      (adj[b] = adj[b] || []).push(a);
      if (s.a.terminus) termini.push(a);
      if (s.b.terminus) termini.push(b);
    });
    var dist = {}, queue = [];
    termini.forEach(function (t) {
      if (dist[t] === undefined) { dist[t] = 0; queue.push(t); }
    });
    for (var qi = 0; qi < queue.length; qi++) {
      var u = queue[qi];
      (adj[u] || []).forEach(function (v) {
        if (dist[v] === undefined) { dist[v] = dist[u] + 1; queue.push(v); }
      });
    }
    var shinkansenGroups = {};
    segments.forEach(function (s) {
      if (s.kind === "shinkansen") {
        shinkansenGroups[s.a.group] = true;
        shinkansenGroups[s.b.group] = true;
      }
    });
    segments.forEach(function (s) {
      s.a.shinkansen_stop = !!shinkansenGroups[s.a.group];
      s.b.shinkansen_stop = !!shinkansenGroups[s.b.group];
      s.topo_overlap = (pairCount[stationPairKey(s)] > 1 &&
        !TOPO_OVERLAP_FALSE_OVERRIDES[s.line + "|" + s.a.name + "|" + s.b.name] &&
        !TOPO_OVERLAP_FALSE_OVERRIDES[s.line + "|" + s.b.name + "|" + s.a.name]) ||
        !!TOPO_OVERLAP_OVERRIDES[s.line + "|" + s.a.name + "|" + s.b.name] ||
        !!TOPO_OVERLAP_OVERRIDES[s.line + "|" + s.b.name + "|" + s.a.name];
      var da = dist[nodeKey(s, "a")], db = dist[nodeKey(s, "b")];
      var d = Math.min(da === undefined ? 99 : da, db === undefined ? 99 : db);
      s.topo_near_terminus = d <= 1;
    });
    topologyDone.add(segments);
    return segments;
  }

  /* 値行列・曖昧さ行列のキャッシュ（区間配列×質問配列）。
     シミュレーション／テストで同じプールから何百ゲームも作る場合に、
     ゲームごとの再計算（質問数×区間数の answer 呼び出し）を避ける。
     区間データは不変として扱う。 */
  var matrixCache = new WeakMap(); // segments -> WeakMap(questions -> {values, ambiguities})
  function cachedMatrices(segments, questions) {
    var byQuestions = matrixCache.get(segments);
    if (!byQuestions) {
      byQuestions = new WeakMap();
      matrixCache.set(segments, byQuestions);
    }
    var cached = byQuestions.get(questions);
    if (cached) return cached;
    var values = questions.map(function (q) {
      return segments.map(function (s) {
        var v = q.answer(s);
        if (v === null || v === undefined) return -1;
        return q.type === "station" ? v : (v ? 1 : 0);
      });
    });
    var ambiguities = questions.map(function (q) {
      return segments.map(function (s) { return ambiguityOf(s, q.id, q); });
    });
    cached = { values: values, ambiguities: ambiguities };
    byQuestions.set(questions, cached);
    return cached;
  }

  function Game(segments, options) {
    options = options || {};
    this.segments = computeTopology(segments);
    this.rng = options.rng || Math.random;
    this.maxQuestions = options.maxQuestions || 30;
    this.maxGuesses = options.maxGuesses || 3;
    this.guessThreshold = options.guessThreshold || 0.6;
    this.winningBoost = options.winningBoost || 1.8;
    // 序盤チューニング（感度・微調整の検証用オプション。
    // 既定値は従来挙動）: 序盤のLv.3割引とランダム温度・候補幅
    this.earlyHardness3Factor = options.earlyHardness3Factor === undefined
      ? 1 : options.earlyHardness3Factor;
    this.openingTemperature = options.openingTemperature === undefined
      ? 0.16 : options.openingTemperature;
    this.openingTopK = options.openingTopK === undefined
      ? 10 : options.openingTopK;
    // 片方一致プローブ: 回答3回のうち1回を中盤〜終盤に早めに使う
    // （probeAt問目以降、トップ候補がprobeThreshold以上なら回答する。
    // 2026-12-24シミュレーションで全国・南関東とも改善し既定ON）
    this.probeAt = options.probeAt === undefined ? 18 : options.probeAt;
    this.probeThreshold = options.probeThreshold === undefined
      ? 0.25 : options.probeThreshold;
    // 類似質問の抑制強度（検証用オプション。既定が本番値）:
    // family 2回目以降は familyRepeatFactor^既出数、
    // 類似グループは各グループの factor^既出数 を掛ける。
    // similarFactorScale はグループ factor の指数倍率（0で無効化）。
    this.familyRepeatFactor = options.familyRepeatFactor === undefined
      ? 0.75 : options.familyRepeatFactor;
    this.similarFactorScale = options.similarFactorScale === undefined
      ? 0.4 : options.similarFactorScale;
    this.lastGuessAtQuestion = -Infinity;
    // 全国版など、質問セットと事前計算済み行列を外から渡せる。
    // values[q][i] は -1(null) / 0,1 / 0,1,2 の整数配列（Int8Array可）。
    this.questions = options.questions || QUESTIONS;
    if (options.values && options.ambiguities) {
      this.values = options.values;
      this.ambiguities = options.ambiguities;
    } else if (!options.values && !options.ambiguities) {
      var matrices = cachedMatrices(segments, this.questions);
      this.values = matrices.values;
      this.ambiguities = matrices.ambiguities;
    } else {
      this.values = options.values || this.questions.map(function (q) {
        return segments.map(function (s) {
          var v = q.answer(s);
          if (v === null || v === undefined) return -1;
          return q.type === "station" ? v : (v ? 1 : 0);
        });
      });
      this.ambiguities = options.ambiguities || this.questions.map(function (q) {
        return segments.map(function (s) { return ambiguityOf(s, q.id, q); });
      });
    }
    // 事後確率が極小の候補は期待情報量等の集計から外す（全国版の計算量対策）。
    this.activeThreshold = options.activeThreshold === undefined
      ? 1e-7 : options.activeThreshold;
    this.posterior = new Float64Array(segments.length).fill(1 / segments.length);
    this._posteriorVersion = 0;
    this._entropyVersion = -1;
    this._entropyCache = 0;
    this.asked = [];        // {question, answer}
    this.askedIds = {};
    this.familyCount = {};
    this.labelishCount = 0;
    this.guesses = [];      // {segment, feedback}
    this.pendingGuess = null;
    this.finished = false;
    this.result = null;     // {win, segment}
    this.lastCategory = null;
    this.history = [];      // 状態スナップショットのスタック（戻る用）
  }

  Game.prototype.entropy = function () {
    // 事後分布が変わるまでキャッシュする（質問選択で全質問分呼ばれる）
    if (this._entropyVersion === this._posteriorVersion) {
      return this._entropyCache;
    }
    var h = 0;
    for (var i = 0; i < this.posterior.length; i++) {
      var p = this.posterior[i];
      if (p > this.activeThreshold) h -= p * Math.log2(p);
    }
    this._entropyVersion = this._posteriorVersion;
    this._entropyCache = h;
    return h;
  };

  /* 現在の候補数（表示用）。事後分布のエントロピーから実効候補数
     2^H を返す（均等分布なら全区間数、1区間に集中すれば1）。
     候補名や地域名は出さず、数のみをUIに出すための値。 */
  Game.prototype.candidateCount = function () {
    var total = 0;
    for (var i = 0; i < this.posterior.length; i++) total += this.posterior[i];
    if (!(total > 0) || !isFinite(total)) return 0;
    var n = Math.round(Math.pow(2, this.entropy()));
    return Math.max(1, Math.min(this.segments.length, n));
  };

  /* 回答フィードバックによる候補制約。
     質問への回答と違い、回答へのフィードバックには「たぶん」が無いので、
     ソフトな尤度ではなく硬い制約として扱う:
       - 既に回答した駅ペア（他系統含む）は二度と回答しない
       - 「1駅だけ合っている」(partial) の後は、その駅（乗換グループ）を
         含む区間だけが候補になる。次回回答が無関係な区間になることはない
       - 「どちらも違う」(different) の後は、どちらの駅も含まない区間だけ
     制約は this.guesses から導出するので、戻る操作でも自動で巻き戻る。
     フィードバック同士が矛盾して候補が空になる場合（駅名と乗換グループの
     読み違い等）は、片方一致を優先して段階的に緩和する:
       0: 全制約 / 1: different を落とす / 2: 直近の partial のみ残す /
       3: 既回答ペアの除外のみ（これも空なら候補なし＝回答しない） */
  Game.prototype._eligibleAtRelax = function (relax) {
    var partials = [], differents = [], guessedKeys = {};
    this.guesses.forEach(function (g) {
      if (g.feedback === "correct") return;
      guessedKeys[stationPairKey(g.segment)] = true;
      if (g.feedback === "partial") partials.push(g.segment);
      else if (g.feedback === "different") differents.push(g.segment);
    });
    if (relax >= 2) {
      partials = partials.length ? [partials[partials.length - 1]] : [];
    }
    if (relax >= 1) differents = [];
    if (relax >= 3) partials = [];
    var out = [];
    for (var i = 0; i < this.segments.length; i++) {
      var seg = this.segments[i], ok = true, j;
      if (guessedKeys[stationPairKey(seg)]) ok = false;
      for (j = 0; j < partials.length && ok; j++) {
        if (!sharesStationGroup(seg, partials[j])) ok = false;
      }
      for (j = 0; j < differents.length && ok; j++) {
        if (sharesStationGroup(seg, differents[j])) ok = false;
      }
      if (ok) out.push(i);
    }
    return out;
  };
  /* 現在の制約で回答可能な候補の添字。厳しい順に試し、最初に
     空でなかった緩和段階の候補を返す（全段階空なら空配列）。 */
  Game.prototype.eligibleIndices = function () {
    // 制約は guesses の履歴だけで決まるので、履歴が同じ間はキャッシュする
    // （戻る操作で履歴が変わればキーも変わる）。戻り値は読み取り専用。
    var key = this.guesses.map(function (g) {
      return stationPairKey(g.segment) + ":" + g.feedback;
    }).join(";");
    if (this._eligibleCache && this._eligibleCache.key === key) {
      return this._eligibleCache.indices;
    }
    var indices = [];
    for (var relax = 0; relax <= 3; relax++) {
      var idx = this._eligibleAtRelax(relax);
      if (idx.length) { indices = idx; break; }
    }
    this._eligibleCache = { key: key, indices: indices };
    return indices;
  };
  /* 事後確率の台を制約内へ寄せる。制約外の候補は0にし、制約内の
     確率質量が0なら制約内へ一様分布で戻す（全候補0のフォールバックで
     既回答区間や片方一致に反する区間が復活しないようにする）。 */
  Game.prototype._enforceGuessConstraints = function () {
    var eligible = this.eligibleIndices();
    if (!eligible.length) {
      this.posterior.fill(0);
      return eligible;
    }
    var inEligible = {};
    eligible.forEach(function (i) { inEligible[i] = true; });
    var total = 0;
    for (var i = 0; i < this.posterior.length; i++) {
      if (!inEligible[i] || !(this.posterior[i] > 0) ||
          !isFinite(this.posterior[i])) {
        this.posterior[i] = 0;
      }
      total += this.posterior[i];
    }
    if (total > 0 && isFinite(total)) {
      for (var j = 0; j < this.posterior.length; j++) {
        this.posterior[j] /= total;
      }
    } else {
      this.posterior.fill(0);
      var self = this;
      eligible.forEach(function (idx) {
        self.posterior[idx] = 1 / eligible.length;
      });
    }
    return eligible;
  };

  /* トップ候補は制約内の候補から選ぶ。制約外の候補にどれだけ
     事後確率が残っていても（手作業の状態・矛盾時など）、
     次回回答が制約に反することはない。候補が無ければ segment は null。 */
  Game.prototype.topCandidate = function () {
    var eligible = this.eligibleIndices();
    var best = -1, bestP = -1;
    for (var k = 0; k < eligible.length; k++) {
      var i = eligible[k];
      if (this.posterior[i] > bestP) { bestP = this.posterior[i]; best = i; }
    }
    if (best < 0) return { index: -1, segment: null, prob: 0 };
    return { index: best, segment: this.segments[best], prob: bestP };
  };

  /* 質問ごとの (値×曖昧さ) グループ重み。メンバー一覧は質問ごとに
     固定、重みは事後分布バージョンごとにキャッシュする
     （全国一括プールでの質問選択の高速化）。 */
  /* (値×曖昧さ) グループのメンバー一覧は行列が同じならゲームを跨いで
     共通なので、行列配列をキーにキャッシュする。 */
  var gainGroupsCache = new WeakMap(); // values[qi] -> WeakMap(ambiguities[qi] -> groups)
  function memberGroupsFor(vals, ambs) {
    var byAmbs = gainGroupsCache.get(vals);
    if (!byAmbs) {
      byAmbs = new WeakMap();
      gainGroupsCache.set(vals, byAmbs);
    }
    var memberGroups = byAmbs.get(ambs);
    if (memberGroups) return memberGroups;
    var byKey = {};
    memberGroups = [];
    for (var mi = 0; mi < vals.length; mi++) {
      var mkey = vals[mi] + "|" + ambs[mi];
      if (!byKey[mkey]) {
        byKey[mkey] = { v: vals[mi], amb: ambs[mi], members: [] };
        memberGroups.push(byKey[mkey]);
      }
      byKey[mkey].members.push(mi);
    }
    memberGroups.forEach(function (mg) {
      mg.members = Int32Array.from(mg.members);
    });
    byAmbs.set(ambs, memberGroups);
    return memberGroups;
  }

  Game.prototype._groupWeights = function (qi) {
    if (!this._groupWeightsCache ||
        this._groupWeightsCache.version !== this._posteriorVersion) {
      this._groupWeightsCache = { version: this._posteriorVersion, byQi: {} };
    }
    var cached = this._groupWeightsCache.byQi[qi];
    if (cached) return cached;
    // p*log2(p) は事後分布バージョンごとに1回だけ計算して全質問で共有する
    var plogp = this._groupWeightsCache.plogp;
    if (!plogp) {
      plogp = new Float64Array(this.posterior.length);
      for (var pi = 0; pi < this.posterior.length; pi++) {
        var pp = this.posterior[pi];
        if (pp > this.activeThreshold) plogp[pi] = pp * Math.log2(pp);
      }
      this._groupWeightsCache.plogp = plogp;
    }
    var memberGroups = memberGroupsFor(this.values[qi], this.ambiguities[qi]);
    var posterior = this.posterior, threshold = this.activeThreshold;
    var groups = [];
    for (var gi = 0; gi < memberGroups.length; gi++) {
      var mg = memberGroups[gi];
      var w = 0, wlogw = 0, members = mg.members;
      for (var mj = 0; mj < members.length; mj++) {
        var idx = members[mj];
        var p = posterior[idx];
        if (p <= threshold) continue;
        w += p;
        wlogw += plogp[idx];
      }
      if (w > 0) groups.push({ v: mg.v, amb: mg.amb, w: w, wlogw: wlogw });
    }
    this._groupWeightsCache.byQi[qi] = groups;
    return groups;
  };

  /* 期待情報量（たぶん・わからない回答も予測分布に含む） */
  Game.prototype.expectedInfoGain = function (qi) {
    var q = this.questions[qi];
    var groups = this._groupWeights(qi);
    var hNow = this.entropy();
    var options = answerOptions(q);
    var expectedH = 0;
    for (var oi = 0; oi < options.length; oi++) {
      var ans = options[oi];
      var pAns = 0, h = 0;
      for (var gi = 0; gi < groups.length; gi++) {
        var g = groups[gi];
        var trueVal = g.v === -1 ? null : (q.type === "station" ? g.v : g.v === 1);
        var lik = likelihood(q, trueVal, g.amb)[ans];
        pAns += g.w * lik;
        if (lik > 0) {
          // 回答後のエントロピー: -Σ (w_i L / pAns) log2(w_i L / pAns)
          // Σ_i w_i L log2(w_i L) = L * (wlogw + w log2 L)
          h += lik * (g.wlogw + g.w * Math.log2(lik));
        }
      }
      if (pAns <= 0) continue;
      var hAfter = -(h / pAns) + Math.log2(pAns);
      expectedH += pAns * hAfter;
    }
    return hNow - expectedH;
  };

  Game.prototype.questionScore = function (qi) {
    var q = this.questions[qi];
    var n = this.asked.length;
    if (q.labelish && (n >= 3 || this.labelishCount >= 1)) return -Infinity;
    // 序盤3問は区間の性格が分かる質問から始める（駅名系は4問目以降）。
    if (n < 3 && NAME_QUESTION_IDS[q.id]) return -Infinity;
    if (NAME_LENGTH_IDS[q.id]) {
      // 文字数系は序盤5問では出さない（地方で濃い属性が不明なため
      // 情報利得で序盤に寄りやすい。面白さ優先で後ろに寄せる）
      if (n < 5) return -Infinity;
      for (var askedId in NAME_LENGTH_IDS) {
        if (this.askedIds[askedId]) return -Infinity;
      }
    }
    if ((this.familyCount[q.family] || 0) >=
        (FAMILY_LIMITS[q.family] === undefined
          ? FAMILY_LIMIT_DEFAULT : FAMILY_LIMITS[q.family]))
        return -Infinity;
    if (q.winning) {
      // ウイニングラン用は終盤のみ: 15問目以降か、トップ候補が
      // ある程度絞れている（事後確率0.45以上）ときだけ候補に入れる。
      var topP = 0;
      for (var ti = 0; ti < this.posterior.length; ti++) {
        if (this.posterior[ti] > topP) topP = this.posterior[ti];
      }
      if (n < 15 && topP < 0.45) return -Infinity;
    }
    if (q.unlock || q.unlockAny) {
      // 条件付き解禁: 指定質問の答えが濃厚（事後確率の合計が閾値以上）
      // になってから候補に入れる。路面電車セット・ローカル線セット用。
      // unlock は全条件、unlockAny はいずれか1条件で解禁する。
      var self = this;
      var condShare = function (cond) {
        // 地方事後確率ゲート（全国版の地方選択なし運用用）:
        // cond.region を含む区間の事後確率合計を返す
        // シェアのキャッシュは selectQuestion の1回の走査内だけ有効
        // （single_track 等の条件は複数質問で共有される。走査外の
        // 直接呼び出しでは毎回計算し、手作業の事後確率変更にも追随する）
        var shareCache = self._shareCache;
        if (cond.region) {
          if (shareCache && shareCache.region[cond.region] !== undefined) {
            return shareCache.region[cond.region];
          }
          var rshare = 0;
          for (var rk = 0; rk < self.segments.length; rk++) {
            var regs = self.segments[rk].regions;
            if (regs && regs.indexOf(cond.region) >= 0) {
              rshare += self.posterior[rk];
            }
          }
          if (shareCache) shareCache.region[cond.region] = rshare;
          return rshare;
        }
        var condKey = cond.id + "|" + String(cond.value);
        if (shareCache && shareCache.cond[condKey] !== undefined) {
          return shareCache.cond[condKey];
        }
        if (!self._questionIndexById) {
          self._questionIndexById = {};
          self.questions.forEach(function (qq, idx) {
            self._questionIndexById[qq.id] = idx;
          });
        }
        var uqi = self._questionIndexById[cond.id];
        if (uqi === undefined) return -1;
        var share = 0, uvals = self.values[uqi];
        var isStation = self.questions[uqi].type === "station";
        for (var uk = 0; uk < uvals.length; uk++) {
          var uv = uvals[uk] === -1 ? null
            : (isStation ? uvals[uk] : uvals[uk] === 1);
          if (uv === cond.value) share += self.posterior[uk];
        }
        if (shareCache) shareCache.cond[condKey] = share;
        return share;
      };
      if (q.unlock) {
        for (var ui = 0; ui < q.unlock.length; ui++) {
          if (condShare(q.unlock[ui]) < q.unlock[ui].threshold) {
            return -Infinity;
          }
        }
      }
      if (q.unlockAny) {
        var anyOk = false;
        for (var ai2 = 0; ai2 < q.unlockAny.length; ai2++) {
          if (condShare(q.unlockAny[ai2]) >= q.unlockAny[ai2].threshold) {
            anyOk = true; break;
          }
        }
        if (!anyOk) return -Infinity;
      }
    }
    var gain = this.expectedInfoGain(qi);
    if (gain <= 0.001) return -Infinity;
    var score = gain * CATEGORY_WEIGHT[q.type] * TIER[q.tier].weight;
    // 残っている候補の多くで答えが割れる質問は、期待情報量の低下に
    // 加えてさらに割り引く（曖昧な属性で無理に区別しない）。
    var wAmb = 0;
    var scoreGroups = this._groupWeights(qi);
    for (var ai = 0; ai < scoreGroups.length; ai++) {
      wAmb += scoreGroups[ai].w * scoreGroups[ai].amb;
    }
    if (wAmb > 0) score *= 1 - 0.3 * wAmb;
    // 事業者カテゴリは序盤の当たり付けとして使う。路線述語の抑制だけでは
    // 上位に入らず死に質問になるため、序盤限定の eligibility 内で底上げする。
    if (q.labelish) score *= 1.7;
    // 序盤（1〜5問目）は答えやすい質問を優遇し、テンポよく入れる。
    if (n < 5 && q.hardness === 1 && !q.labelish) score *= 1.25;
    if (n < 5 && q.hardness === 3) score *= this.earlyHardness3Factor;
    // 文字数系は中盤前半も抑える（6〜10問目は半分程度の重み）
    if (NAME_LENGTH_IDS[q.id] && n < 10) score *= 0.55;
    // 序盤は区間・路線述語（5択）に寄せ、駅述語（3値）は中盤以降に
    // 増やす。2駅を頭の中でチェックするモードへの切り替えを急がない。
    if (q.type === "station") {
      if (n < 3) score *= 0.6;
      else if (n < 5) score *= 0.8;
    }
    if (q.winning) score *= this.winningBoost;
    if (q.type === "line" && n >= 3) score *= 0.85;
    if (this.lastCategory === q.type) score *= 0.8;
    var famAsked = this.familyCount[q.family] || 0;
    if (famAsked >= 1) {
      score *= Math.pow(this.familyRepeatFactor, famAsked);
    }
    if (this.similarFactorScale > 0) {
      for (var sgi = 0; sgi < SIMILAR_GROUPS.length; sgi++) {
        var sgroup = SIMILAR_GROUPS[sgi];
        if (!inSimilarGroup(sgroup, q.id)) continue;
        var similarAsked = similarGroupCount(sgroup, this.askedIds);
        if (similarAsked >= 1) {
          score *= Math.pow(sgroup.factor,
                            similarAsked * this.similarFactorScale);
        }
      }
    }
    // 回答分布が偏りすぎる質問は終盤のみ（winning は上のゲートで判定済み）
    if (n < 16 && !q.winning) {
      var wTrue = 0, wKnown = 0;
      for (var i = 0; i < scoreGroups.length; i++) {
        if (scoreGroups[i].v === -1) continue;
        wKnown += scoreGroups[i].w;
        if (scoreGroups[i].v > 0) wTrue += scoreGroups[i].w;
      }
      if (wKnown > 0) {
        var frac = wTrue / wKnown;
        if (frac > 0.97 || frac < 0.03) return -Infinity;
      }
    }
    return score;
  };

  Game.prototype.selectQuestion = function () {
    var scored = [];
    this._shareCache = { region: {}, cond: {} };
    for (var qi = 0; qi < this.questions.length; qi++) {
      if (this.askedIds[this.questions[qi].id]) continue;
      var s = this.questionScore(qi);
      if (isFinite(s)) scored.push({ qi: qi, score: s });
    }
    this._shareCache = null;
    if (!scored.length) return null;
    scored.sort(function (a, b) { return b.score - a.score; });
    // 序盤は候補幅と温度を上げ、毎回同じ始まり方にならないようにする。
    var opening = this.asked.length < 3;
    var top = scored.slice(0, opening ? this.openingTopK : 5);
    var T = opening ? this.openingTemperature : 0.04;
    var weights = top.map(function (t) { return Math.exp(t.score / T); });
    var sum = weights.reduce(function (a, b) { return a + b; }, 0);
    var r = this.rng() * sum;
    for (var i = 0; i < top.length; i++) {
      r -= weights[i];
      if (r <= 0) return this.questions[top[i].qi];
    }
    return this.questions[top[0].qi];
  };

  Game.prototype.shouldGuess = function () {
    if (this.guesses.length >= this.maxGuesses) return false;
    // 回答の連打で情報を取るのを防ぐ: 前回回答から3問空ける（最終盤を除く）
    if (this.asked.length - this.lastGuessAtQuestion < 3 &&
        this.asked.length < this.maxQuestions) return false;
    var top = this.topCandidate();
    if (!top.segment) return false; // 制約内の候補が無い（既回答のみ等）
    if (this.asked.length >= 12 && top.prob >= this.guessThreshold) return true;
    if (this.probeAt !== null && this.guesses.length === 0 &&
        this.asked.length >= this.probeAt &&
        top.prob >= this.probeThreshold) return true;
    if (this.asked.length >= 24 && this.guesses.length === 0) return true;
    if (this.asked.length >= this.maxQuestions) return true;
    return false;
  };

  Game.prototype._guessAction = function () {
    var top = this.topCandidate();
    if (!top.segment) return null;
    this.pendingGuess = top.segment;
    return { type: "guess", segment: this.pendingGuess,
             label: guessLabel(this.segments, this.pendingGuess),
             alternatives: pairSegments(this.segments, this.pendingGuess),
             guessNumber: this.guesses.length + 1 };
  };
  Game.prototype._finishLose = function () {
    this.finished = true;
    this.result = { win: false, segment: null };
    return { type: "end", result: this.result };
  };

  Game.prototype.nextAction = function () {
    if (this.finished) return { type: "end", result: this.result };
    if (this.shouldGuess()) {
      return this._guessAction() || this._finishLose();
    }
    if (this.asked.length >= this.maxQuestions) {
      // 最終盤は間隔ルールより回答を優先する（shouldGuess 側で許可済みのはず。
      // ここに来るのは回答回数を使い切った場合など）
      if (this.guesses.length < this.maxGuesses) {
        var last = this._guessAction();
        if (last) return last;
      }
      return this._finishLose();
    }
    var q = this.selectQuestion();
    if (!q) { // 質問が尽きたら当てにいく
      if (this.guesses.length < this.maxGuesses) {
        var action = this._guessAction();
        if (action) return action;
      }
      return this._finishLose();
    }
    return { type: "question", question: q, number: this.asked.length + 1 };
  };

  /* 直前の回答（質問への回答・回答へのフィードバック）を取り消すための
     状態スナップショット。回答の直前に積む。 */
  Game.prototype.snapshot = function () {
    this._posteriorVersion++;
    this.history.push({
      posterior: Float64Array.from(this.posterior),
      asked: this.asked.slice(),
      askedIds: Object.assign({}, this.askedIds),
      familyCount: Object.assign({}, this.familyCount),
      labelishCount: this.labelishCount,
      guesses: this.guesses.slice(),
      pendingGuess: this.pendingGuess,
      finished: this.finished,
      result: this.result,
      lastCategory: this.lastCategory,
      lastGuessAtQuestion: this.lastGuessAtQuestion
    });
  };
  Game.prototype.canUndo = function () { return this.history.length > 0; };
  Game.prototype.undo = function () {
    var snap = this.history.pop();
    if (!snap) return false;
    this._posteriorVersion++;
    this.posterior = snap.posterior;
    this.asked = snap.asked;
    this.askedIds = snap.askedIds;
    this.familyCount = snap.familyCount;
    this.labelishCount = snap.labelishCount;
    this.guesses = snap.guesses;
    this.pendingGuess = snap.pendingGuess;
    this.finished = snap.finished;
    this.result = snap.result;
    this.lastCategory = snap.lastCategory;
    this.lastGuessAtQuestion = snap.lastGuessAtQuestion;
    return true;
  };

  Game.prototype.answerQuestion = function (question, answer) {
    this.snapshot();
    var qi = this.questions.indexOf(question);
    var vals = this.values[qi];
    var ambs = this.ambiguities[qi];
    var likCache = {};
    var total = 0;
    var weights = new Float64Array(vals.length);
    for (var i = 0; i < vals.length; i++) {
      var v = vals[i];
      var key = v + "|" + ambs[i];
      if (!(key in likCache)) {
        var trueVal = v === -1 ? null : (question.type === "station" ? v : v === 1);
        likCache[key] = likelihood(question, trueVal, ambs[i])[answer];
      }
      weights[i] = this.posterior[i] * likCache[key];
      total += weights[i];
    }
    // 全候補の尤度が0になる極端なケースでは、ゼロ除算で事後確率が
    // NaN にならないよう、更新前の分布を保つ。更新前から全候補0なら
    // _enforceGuessConstraints が制約内へ一様分布で戻す（全区間へ
    // 戻すと、既回答区間や片方一致に反する区間が復活してしまう）。
    if (total > 0 && isFinite(total)) {
      for (var j = 0; j < vals.length; j++) this.posterior[j] = weights[j] / total;
    }
    // 質問への回答で、回答フィードバックの制約が緩むことはない
    this._enforceGuessConstraints();
    this.asked.push({ question: question, answer: answer });
    this.askedIds[question.id] = true;
    this.familyCount[question.family] = (this.familyCount[question.family] || 0) + 1;
    if (question.labelish) this.labelishCount++;
    this.lastCategory = question.type;
  };

  Game.prototype.answerGuess = function (feedback) {
    this.snapshot();
    var guessed = this.pendingGuess;
    this.lastGuessAtQuestion = this.asked.length;
    this.guesses.push({ segment: guessed, feedback: feedback });
    this.pendingGuess = null;
    if (feedback === "correct") {
      this.finished = true;
      this.result = { win: true, segment: guessed };
      return;
    }
    /* フィードバックは硬い制約として効かせる（_eligibleAtRelax 参照）。
       以前は partial でも共有しない候補に尤度0.02が残り、事後確率の
       集中次第で「1駅だけ合っている」の次に無関係な区間を回答したり、
       全候補0のフォールバックで既回答区間が復活したりし得た。
       制約内の確率質量が0（質問への回答で潰れていた・矛盾等）なら、
       制約内へ一様分布で戻してから続ける。 */
    this._enforceGuessConstraints();
    if (this.guesses.length >= this.maxGuesses ||
        this.asked.length >= this.maxQuestions) {
      this.finished = true;
      this.result = { win: false, segment: null };
    }
  };

  /* 結果画面・修正提案用: 区間の属性一覧と、対戦中の回答との食い違い */
  function dbValueLabel(question, seg) {
    var v = question.answer(seg);
    if (v === null || v === undefined) return "不明";
    if (question.type === "station") {
      var labels = question.answerLabels || LABELS_STATION;
      return [labels.none, labels.one, labels.both][v];
    }
    return v ? "はい" : "いいえ";
  }
  function isMismatch(question, playerAnswer, seg) {
    var v = question.answer(seg);
    if (v === null || v === undefined || playerAnswer === "unknown") return false;
    if (question.type === "station") {
      return ["none", "one", "both"][v] !== playerAnswer;
    }
    if (v === true) return playerAnswer === "no" || playerAnswer === "probably_no";
    return playerAnswer === "yes" || playerAnswer === "probably_yes";
  }
  Game.prototype.describeSegment = function (seg) {
    var self = this;
    return this.questions.map(function (q) {
      var askedEntry = null;
      self.asked.forEach(function (e) { if (e.question.id === q.id) askedEntry = e; });
      var amb = ambiguityOf(seg, q.id, q);
      return {
        questionId: q.id, text: q.text, type: q.type,
        answerLabels: q.answerLabels || null,
        dbValue: dbValueLabel(q, seg),
        ambiguity: amb,
        playerAnswer: askedEntry ? askedEntry.answer : null,
        // 答えが割れやすい属性は、食い違いとして強調しない
        mismatch: askedEntry && amb < 0.5
          ? isMismatch(q, askedEntry.answer, seg) : false
      };
    });
  };

  var api = {
    Game: Game, QUESTIONS: QUESTIONS,
    QUESTIONS_SK: QUESTIONS.filter(function (q) { return !q.nationalOnly; }),
    TIER: TIER,
    ANSWERABILITY: ANSWERABILITY, answerRates: answerRates,
    sameStationPair: sameStationPair, stationPairKey: stationPairKey,
    sharesStationGroup: sharesStationGroup,
    pairSegments: pairSegments,
    guessLabel: guessLabel,
    BINARY_ANSWERS: BINARY_ANSWERS, STATION_ANSWERS: STATION_ANSWERS,
    likelihood: likelihood, ambiguityOf: ambiguityOf,
    ruleAmbiguity: ruleAmbiguity,
    /* 不明率・誤答率の感度分析用: Lv.1〜3の率を一律に倍率で振る。
       戻り値の関数で元の率に戻す。 */
    setAnswerabilityScale: function (scale) {
      var saved = {};
      [1, 2, 3].forEach(function (lv) {
        saved[lv] = { unknown: ANSWERABILITY[lv].unknown,
                      error: ANSWERABILITY[lv].error };
        ANSWERABILITY[lv].unknown = Math.min(0.9,
          ANSWERABILITY[lv].unknown * scale);
        ANSWERABILITY[lv].error = Math.min(0.5,
          ANSWERABILITY[lv].error * scale);
      });
      return function () {
        [1, 2, 3].forEach(function (lv) {
          ANSWERABILITY[lv].unknown = saved[lv].unknown;
          ANSWERABILITY[lv].error = saved[lv].error;
        });
      };
    },
    computeTopology: computeTopology,
    FAMILY_LIMITS: FAMILY_LIMITS, SIMILAR_GROUPS: SIMILAR_GROUPS,
    mulberry32: mulberry32,
    dbValueLabel: dbValueLabel, isMismatch: isMismatch
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.SegmentAkinator = api;
})(typeof window !== "undefined" ? window : globalThis);
