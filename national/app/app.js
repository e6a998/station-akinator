"use strict";
(function () {
  var segments = [];
  var game = null;
  var questionOffset = 0; // 地方選択なし（全国一括プール）
  var correctSegment = null;
  var actionHistory = []; // 回答したアクションの履歴（戻る用）
  var currentGuessAction = null;

  var BINARY_LABELS = [
    ["yes", "はい"], ["probably_yes", "たぶんそう"], ["unknown", "わからない"],
    ["probably_no", "たぶんちがう"], ["no", "いいえ"]
  ];
  // 駅述語の選択肢は質問ごとの answerLabels（動詞に合わせた文面）を使う。
  // アイコンは両方●●／片方だけ●○／両方違う○○。
  var STATION_ICONS = { both: "●●", one: "●○", none: "○○" };
  function stationLabels(question) {
    var labels = question.answerLabels ||
      { both: "両方そう", one: "片方だけそう", none: "両方違う" };
    return ["both", "one", "none"].map(function (a) {
      return [a, STATION_ICONS[a] + " " + labels[a]];
    }).concat([["unknown", "わからない"]]);
  }
  var ANSWER_LABEL = {};
  BINARY_LABELS.forEach(function (p) { ANSWER_LABEL[p[0]] = p[1]; });
  function answerLabel(question, answer) {
    if (question && question.type === "station" && answer !== "unknown") {
      var labels = question.answerLabels ||
        { both: "両方そう", one: "片方だけそう", none: "両方違う" };
      return labels[answer];
    }
    return ANSWER_LABEL[answer] || answer;
  }

  function $(id) { return document.getElementById(id); }
  function show(id) {
    ["screen-start", "screen-question", "screen-guess", "screen-result"]
      .forEach(function (s) { $(s).classList.toggle("hidden", s !== id); });
  }
  function segLabel(s) { return s.line + " " + s.a.name + " ― " + s.b.name; }

  var EXAMPLES = [
    "新宿 ― 代々木（JR山手線）",
    "梅田 ― 中津（阪急神戸線）",
    "名古屋 ― 金山（JR東海道本線）",
    "博多 ― 吉塚（JR鹿児島本線）",
    "札幌 ― 桑園（JR函館本線）"
  ];
  var exampleIndex = 0;
  $("btn-example").addEventListener("click", function () {
    exampleIndex = (exampleIndex + 1) % EXAMPLES.length;
    $("example-chip").textContent = EXAMPLES[exampleIndex];
  });

  var SCOPES = {
    segment: { label: "区間", icon: "●━━●" },
    station: { label: "2駅", icon: "●　●" },
    line: { label: "路線", icon: "●━●━●━●" }
  };
  function scopeOf(question) {
    return SCOPES[question.scope || question.type] || SCOPES.segment;
  }
  function candidatesLabel() {
    return "候補 約" + game.candidateCount().toLocaleString("ja-JP") + "件";
  }
  function chancesLabel() {
    var left = 3 - game.guesses.length;
    return "回答チャンス " + "●".repeat(left) + "○".repeat(3 - left);
  }
  function setProgress(fillId, number) {
    $(fillId).style.width = Math.min(100, number / 30 * 100) + "%";
  }

  // 地方選択なし: 全地方のデータを読み込み、全国一括プールで遊ぶ。
  // 直通先などの地方ローカル質問は、対象地方の候補確率が60%以上に
  // なるまで解禁しない（questionsForNation のゲート）。
  function loadAllRegions(done) {
    var regions = window.NationalQuestions.REGIONS;
    var remaining = regions.filter(function (region) {
      return !(window.NATIONAL_REGION_DATA &&
               window.NATIONAL_REGION_DATA[region]);
    });
    if (!remaining.length) { done(); return; }
    var left = remaining.length;
    remaining.forEach(function (region) {
      var script = document.createElement("script");
      var assetVersion = (window.SEGMENT_AKINATOR_CONFIG || {})
        .assetVersion || "";
      script.src = "data/" +
        window.NationalQuestions.REGION_SLUGS[region] + ".js" +
        (assetVersion ? "?v=" + assetVersion : "");
      script.onload = function () { if (--left === 0) done(); };
      script.onerror = function () {
        $("start-note").textContent = "データを読み込めませんでした。";
      };
      document.head.appendChild(script);
    });
  }
  function start() {
    loadAllRegions(function () {
      segments = window.NationalDecode.mergeNation(
        window.NATIONAL_REGION_DATA);
      window.SegmentAkinator.computeTopology(segments);
      var questions = window.NationalQuestions.questionsForNation(0.6);
      var matrices = window.NationalDecode.buildMatrices(
        questions, segments, window.SegmentAkinator.ambiguityOf);
      game = new window.SegmentAkinator.Game(segments, {
        questions: questions,
        values: matrices.values,
        ambiguities: matrices.ambiguities,
        maxQuestions: 30,
        // 全国一括では事後確率の集中が遅いため、回答の閾値を下げる
        // （シミュレーションで勝率・平均質問数とも改善を確認）
        guessThreshold: 0.45
      });
      correctSegment = null;
      actionHistory = [];
      $("btn-copy").textContent = "修正提案をコピー";
      step();
    });
  }

  function step() {
    render(game.nextAction());
  }

  function render(action) {
    if (action.type === "question") {
      show("screen-question");
      refreshUndo();
      $("q-number").textContent = "質問 " + (action.number + questionOffset) + " / 30";
      $("q-candidates").textContent = candidatesLabel();
      $("q-guesses").textContent = chancesLabel();
      setProgress("q-progress-fill", action.number + questionOffset);
      var scopeKey = action.question.scope || action.question.type;
      var scope = scopeOf(action.question);
      $("q-scope").className = "q-scope " + scopeKey;
      $("q-scope-icon").textContent = scope.icon;
      $("q-scope-label").textContent = scope.label;
      $("q-text").textContent = action.question.text;
      var note = $("q-note");
      note.innerHTML = "";
      if (action.question.note) {
        note.appendChild(document.createTextNode(action.question.note));
        if (action.question.id === "color_warm") {
          ["#e53935", "#f57c00", "#fbc02d", "#ec407a"].forEach(function (c) {
            var dot = document.createElement("span");
            dot.className = "color-dot";
            dot.style.background = c;
            note.appendChild(dot);
          });
        }
      }
      note.classList.toggle("hidden", !action.question.note);
      var box = $("q-answers");
      box.innerHTML = "";
      box.className = action.question.type === "station"
        ? "is-station" : "is-binary";
      var labels = action.question.type === "station"
        ? stationLabels(action.question) : BINARY_LABELS;
      labels.forEach(function (p) {
        var btn = document.createElement("button");
        btn.textContent = p[1];
        btn.dataset.ans = p[0];
        btn.className = "ans-" + p[0];
        btn.addEventListener("click", function () {
          actionHistory.push(action);
          game.answerQuestion(action.question, p[0]);
          step();
        });
        box.appendChild(btn);
      });
    } else if (action.type === "guess") {
      currentGuessAction = action;
      show("screen-guess");
      refreshUndo();
      $("g-number").textContent = "回答 " + action.guessNumber + " / 3";
      $("g-candidates").textContent = candidatesLabel();
      $("g-guesses").textContent = chancesLabel();
      setProgress("g-progress-fill", game.asked.length + questionOffset);
      var seg = action.segment;
      $("g-station-a").textContent = seg.a.name;
      $("g-station-b").textContent = seg.b.name;
      var lines = [seg.line];
      window.SegmentAkinator.pairSegments(segments, seg).forEach(function (x) {
        if (lines.indexOf(x.line) < 0) lines.push(x.line);
      });
      $("g-lines").textContent = lines.join(" ／ ");
    } else {
      finish(action.result);
    }
  }

  document.querySelectorAll("#g-answers button").forEach(function (btn) {
    btn.addEventListener("click", function () {
      actionHistory.push(currentGuessAction);
      game.answerGuess(btn.dataset.fb);
      step();
    });
  });

  function undo() {
    if (!game.canUndo()) return;
    game.undo();
    var prev = actionHistory.pop();
    if (prev) render(prev); else step();
  }
  function refreshUndo() {
    var can = game && game.canUndo();
    $("btn-undo-q").classList.toggle("hidden", !can);
    $("btn-undo-g").classList.toggle("hidden", !can);
    $("btn-undo-r").classList.toggle("hidden", !can);
  }
  $("btn-undo-q").addEventListener("click", undo);
  $("btn-undo-g").addEventListener("click", undo);
  $("btn-undo-r").addEventListener("click", undo);

  function finish(result) {
    show("screen-result");
    refreshUndo();
    $("btn-copy").textContent = "修正提案をコピー";
    $("r-title").textContent = result.win ? "正解しました" : "当てられませんでした";
    $("r-summary").textContent =
      "質問 " + (game.asked.length + questionOffset) + " 問・回答 " + game.guesses.length + " 回";
    if (result.win) {
      correctSegment = result.segment;
      $("r-answer-input").classList.add("hidden");
      renderAttrs();
    } else {
      correctSegment = null;
      $("r-features").classList.add("hidden");
      $("r-answer-input").classList.remove("hidden");
      $("r-attrs").innerHTML = "";
      $("r-actions").classList.add("hidden");
      $("answer-search").value = "";
      $("answer-candidates").innerHTML = "";
    }
  }

  $("answer-search").addEventListener("input", function (e) {
    var q = e.target.value.trim();
    var box = $("answer-candidates");
    box.innerHTML = "";
    if (!q) return;
    var words = q.split(/[\s　]+/).filter(Boolean);
    segments.filter(function (s) {
      var label = segLabel(s);
      return words.every(function (w) { return label.indexOf(w) >= 0; });
    }).slice(0, 12).forEach(function (s) {
      var btn = document.createElement("button");
      btn.textContent = segLabel(s);
      btn.addEventListener("click", function () {
        correctSegment = s;
        box.innerHTML = "";
        $("answer-search").value = segLabel(s);
        renderAttrs();
      });
      box.appendChild(btn);
    });
  });

  var FEATURE_LABELS = {
    pref_cross: "都道府県境を跨ぐ", city_cross: "市区町村境を跨ぐ",
    common_kanji: "駅名に共通する漢字", name_contains: "駅名がもう片方を含む",
    parallel: "別路線と並行", seaside: "海が見える", river: "川を渡る",
    tunnel: "トンネルを通る", level_crossing: "踏切がある",
    single_track: "単線", day_sparse: "日中は20分に1本以下",
    circular: "環状線",
    win_pref_river: "都道府県境と川を両方跨ぐ",
    win_underground_parallel: "地下で別路線と並行",
    win_both_transfer4: "4路線以上の駅",
    win_animal_name: "駅名に動物の名前", win_color_name: "駅名に色の名前",
    win_seaside_river: "海が見えて川も渡る",
    win_single_tunnel: "単線でトンネルを通る",
    win_recent_opening: "ここ10年以内に開業",
    color_green: "ラインカラーは緑系", color_warm: "ラインカラーは暖色系",
    color_blue: "ラインカラーは青系",
    numbering_2: "ナンバリングの英字は2文字",
    numbering_1: "ナンバリングの英字は1文字",
    numbering_round: "ナンバリングの記号は丸い",
    cars_10plus: "10両以上の列車が走る",
    cars_6minus: "6両以下の列車しか走らない",
    dist_long: "駅と駅の間が長め", dist_short: "駅と駅の間が短め",
    transfer_asym: "片方の駅だけ乗り換えができる",
    both_no_transfer: "その2駅とも乗り換えがない",
    electrified: "電化されている", ic_card: "ICカードが使える"
  };
  function featureLabel(row) {
    if (row.questionId.indexOf("direct_") === 0) {
      var dest = row.text.replace(/^その区間から、その路線を使って/, "")
        .replace(/まで乗り換えなしで行けますか？$/, "");
      return dest + "まで乗り換えなし";
    }
    if (FEATURE_LABELS[row.questionId]) return FEATURE_LABELS[row.questionId];
    return row.text.replace(/ですか？$/, "") + "：" + row.dbValue;
  }
  function renderFeatures(rows) {
    var questions = {};
    game.questions.forEach(function (q) {
      questions[q.id] = q;
    });
    var scored = rows.filter(function (r) {
      return r.playerAnswer && r.playerAnswer !== "unknown" && !r.mismatch;
    }).map(function (r) {
      var q = questions[r.questionId];
      var mine = q.answer(correctSegment);
      var same = 0;
      segments.forEach(function (seg) {
        if (q.answer(seg) === mine) same++;
      });
      var share = same / segments.length;
      // ラベル寄り・駅名系は決め手タグとしては後回しにする
      if (q.labelish) share += 0.35;
      if (q.family && q.family.indexOf("name") === 0) share += 0.2;
      return { row: r, share: share };
    }).sort(function (a, b) { return a.share - b.share; }).slice(0, 3);
    var box = $("r-feature-tags");
    box.innerHTML = "";
    scored.forEach(function (x) {
      var tag = document.createElement("span");
      tag.className = "feature-tag";
      tag.textContent = "✓ " + featureLabel(x.row);
      box.appendChild(tag);
    });
    $("r-features").classList.toggle("hidden", !scored.length);
  }

  function attrRow(r) {
    var div = document.createElement("div");
    div.className = "attr-row" + (r.mismatch ? " mismatch" : "");
    div.dataset.qid = r.questionId;
    div.dataset.dbValue = r.dbValue;
    if (r.ambiguity) div.dataset.ambiguity = r.ambiguity;
    var q = document.createElement("span");
    q.className = "attr-q"; q.textContent = r.text;
    var db = document.createElement("span");
    db.className = "attr-db";
    db.textContent = r.dbValue +
      (r.ambiguity >= 0.5 ? "（答えが割れやすい）"
       : r.ambiguity > 0 ? "（少し割れやすい）" : "");
    div.appendChild(q); div.appendChild(db);
    if (r.playerAnswer) {
      var pl = document.createElement("span");
      pl.className = "attr-player";
      pl.textContent = "あなたの回答: " +
        answerLabel({ type: r.type, answerLabels: r.answerLabels },
                    r.playerAnswer) +
        (r.mismatch ? "（記録と違うかも）" : "");
      div.appendChild(pl);
    }
    var fix = document.createElement("div");
    fix.className = "attr-fix" + (r.mismatch ? "" : " hidden");
    var sel = document.createElement("select");
    sel.className = "fix-value";
    var opts = r.type === "station"
      ? ["", r.answerLabels.both, r.answerLabels.one,
         r.answerLabels.none, "不明"]
      : ["", "はい", "いいえ", "不明"];
    opts.forEach(function (o) {
      var op = document.createElement("option");
      op.value = o; op.textContent = o === "" ? "修正なし" : "正しくは: " + o;
      sel.appendChild(op);
    });
    var memo = document.createElement("input");
    memo.className = "fix-memo";
    memo.placeholder = "メモ（任意）";
    fix.appendChild(sel); fix.appendChild(memo);
    var toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "attr-fix-toggle";
    toggle.textContent = r.mismatch ? "修正を閉じる" : "修正";
    toggle.addEventListener("click", function () {
      var nowHidden = fix.classList.toggle("hidden");
      toggle.textContent = nowHidden ? "修正" : "修正を閉じる";
    });
    div.appendChild(toggle);
    div.appendChild(fix);
    return div;
  }

  function renderAttrs() {
    if (!correctSegment) return;
    var rows = game.describeSegment(correctSegment);
    renderFeatures(rows);
    var box = $("r-attrs");
    box.innerHTML = "";
    var head = document.createElement("p");
    head.textContent = segLabel(correctSegment) + " の属性";
    head.style.fontWeight = "600";
    box.appendChild(head);
    var mismatches = rows.filter(function (r) { return r.mismatch; });
    var rest = rows.filter(function (r) { return !r.mismatch; });
    if (mismatches.length) {
      var mh = document.createElement("p");
      mh.className = "attrs-head";
      mh.textContent = "記録と違うかも（" + mismatches.length + "件）";
      box.appendChild(mh);
      mismatches.forEach(function (r) { box.appendChild(attrRow(r)); });
    }
    var details = document.createElement("details");
    details.className = "attrs-rest";
    var summary = document.createElement("summary");
    summary.textContent = "その他の属性を見る（" + rest.length + "件）";
    details.appendChild(summary);
    rest.forEach(function (r) { details.appendChild(attrRow(r)); });
    box.appendChild(details);
    $("r-actions").classList.remove("hidden");
  }

  function collectProposals() {
    var proposals = [];
    document.querySelectorAll(".attr-row").forEach(function (row) {
      var value = row.querySelector(".fix-value").value;
      var memo = row.querySelector(".fix-memo").value.trim();
      if (!value && !memo) return;
      proposals.push({
        questionId: row.dataset.qid,
        question: row.querySelector(".attr-q").textContent,
        dbValue: row.dataset.dbValue,
        ambiguity: row.dataset.ambiguity
          ? parseFloat(row.dataset.ambiguity) : null,
        proposedValue: value || null,
        memo: memo || null
      });
    });
    return {
      edition: "national-beta",
      segment: correctSegment ? {
        line: correctSegment.line, company: correctSegment.company,
        a: correctSegment.a.name, b: correctSegment.b.name
      } : null,
      proposals: proposals
    };
  }

  $("btn-copy").addEventListener("click", function () {
    var text = JSON.stringify(collectProposals(), null, 2);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        $("btn-copy").textContent = "コピーしました";
      }).catch(function () {
        $("btn-copy").textContent = "コピーできませんでした";
      });
    } else {
      window.prompt("コピーしてください", text);
    }
  });
  $("btn-download").addEventListener("click", function () {
    var blob = new Blob([JSON.stringify(collectProposals(), null, 2)],
                        { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "segment-akinator-corrections.json";
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // 修正提案・意見: 送信先URLが設定されているときだけボタンを出す。
  // 送信はユーザーがボタンを押し、GitHub側で内容を確認して投稿したときだけ起きる。
  var cfg = window.SEGMENT_AKINATOR_CONFIG || {};
  var correctionFormUrl = cfg.correctionFormUrl || "";
  var feedbackUrl = cfg.feedbackUrl || "";
  var googleFormUrl = cfg.googleFormUrl || "";
  if (correctionFormUrl) $("btn-form").classList.remove("hidden");
  if (feedbackUrl) {
    $("btn-feedback").classList.remove("hidden");
    var lf = $("link-feedback");
    lf.href = feedbackUrl;
    lf.classList.remove("hidden");
  }
  if (googleFormUrl) {
    $("btn-google-form").classList.remove("hidden");
    var lg = $("link-google-form");
    lg.href = googleFormUrl;
    lg.classList.remove("hidden");
  }
  $("btn-google-form").addEventListener("click", function () {
    if (!googleFormUrl) return;
    // フォーム項目が不明なためプリフィルせず、提案JSONをコピーして貼れる形にする。
    var json = JSON.stringify(collectProposals(), null, 2);
    var btn = $("btn-google-form");
    var open = function () { window.open(googleFormUrl, "_blank", "noopener"); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(json).then(function () {
        btn.textContent = "提案をコピーしました。フォームに貼ってください";
        open();
      }).catch(open);
    } else {
      open();
    }
  });
  $("btn-feedback").addEventListener("click", function () {
    if (feedbackUrl) window.open(feedbackUrl, "_blank", "noopener");
  });
  $("btn-form").addEventListener("click", function () {
    if (!correctionFormUrl) return;
    var payload = collectProposals();
    var json = JSON.stringify(payload, null, 2);
    var body = "## 修正提案\n\n```json\n" + json + "\n```\n";
    var seg = payload.segment;
    var title = "[修正提案] " + (seg
      ? seg.line + " " + seg.a + "―" + seg.b : "区間不明");
    var url = correctionFormUrl
      .replace("{title}", encodeURIComponent(title))
      .replace("{data}", encodeURIComponent(body));
    if (url.indexOf("{data}") >= 0 || correctionFormUrl.indexOf("{data}") < 0) {
      url = correctionFormUrl +
        (correctionFormUrl.indexOf("?") >= 0 ? "&" : "?") +
        "data=" + encodeURIComponent(body);
    }
    // 事前入力URLは長すぎると切れたり弾かれたりするので、一定長を超えたら
    // 自動遷移せず、コピーしてIssue本文に貼る形へ誘導する。
    if (url.length > 1900) {
      var btn = $("btn-form");
      var fallback = function () {
        btn.textContent = "提案が長すぎます。コピーしてIssueに貼ってください";
        window.prompt("コピーしてIssue本文に貼ってください", body);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(body).then(function () {
          btn.textContent =
            "提案が長いためコピーしました。Issue本文に貼ってください";
          window.open(correctionFormUrl.replace("{title}",
            encodeURIComponent(title)).replace("&body={data}", "")
            .replace("body={data}", ""), "_blank", "noopener");
        }).catch(fallback);
      } else {
        fallback();
      }
      return;
    }
    window.open(url, "_blank", "noopener");
  });
  $("btn-start").addEventListener("click", start);
  $("btn-restart").addEventListener("click", function () {
    show("screen-start");
  });
})();
