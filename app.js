/* ContriCalc – Mobile-first group expense & debt settlement app
   Ported from contriCalc.c by Muktadi */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ContriCalc = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const STORAGE_KEY = "contricalc_state_v1";

  /**
   * Safely evaluate an arithmetic expression (+, -, *, /, parentheses, decimals).
   * Returns { ok: true, value: number } or { ok: false, error: string }.
   * Returns { ok: true, value: 0, empty: true } when input is blank.
   */
  function evaluateExpression(rawInput) {
    const str = String(rawInput == null ? "" : rawInput).trim();
    if (!str) {
      return { ok: true, value: 0, empty: true };
    }

    // Tokenize numbers, operators, and parentheses
    const tokens = [];
    let i = 0;
    while (i < str.length) {
      const ch = str[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if ((ch >= "0" && ch <= "9") || ch === ".") {
        let numStr = "";
        let dotCount = 0;
        while (
          i < str.length &&
          ((str[i] >= "0" && str[i] <= "9") || str[i] === ".")
        ) {
          if (str[i] === ".") dotCount += 1;
          if (dotCount > 1) {
            return { ok: false, error: "Invalid decimal number" };
          }
          numStr += str[i];
          i += 1;
        }
        if (numStr === ".") {
          return { ok: false, error: "Invalid number" };
        }
        tokens.push({ type: "num", value: Number(numStr) });
        continue;
      }
      if ("+-*/()".includes(ch)) {
        tokens.push({ type: "op", value: ch });
        i += 1;
        continue;
      }
      return { ok: false, error: `Unsupported character "${ch}"` };
    }

    // Recursive descent parser:
    // expr   -> term (('+' | '-') term)*
    // term   -> factor (('*' | '/') factor)*
    // factor -> ('+' | '-') factor | primary
    // primary -> num | '(' expr ')'
    let pos = 0;

    function peek() {
      return tokens[pos] || null;
    }

    function consume() {
      const t = tokens[pos];
      pos += 1;
      return t;
    }

    function parseExpr() {
      let left = parseTerm();
      while (peek() && peek().type === "op" && (peek().value === "+" || peek().value === "-")) {
        const op = consume().value;
        const right = parseTerm();
        left = op === "+" ? left + right : left - right;
      }
      return left;
    }

    function parseTerm() {
      let left = parseFactor();
      while (peek() && peek().type === "op" && (peek().value === "*" || peek().value === "/")) {
        const op = consume().value;
        const right = parseFactor();
        if (op === "/") {
          if (right === 0) {
            throw new Error("Division by zero");
          }
          left = left / right;
        } else {
          left = left * right;
        }
      }
      return left;
    }

    function parseFactor() {
      const tok = peek();
      if (tok && tok.type === "op" && (tok.value === "+" || tok.value === "-")) {
        consume();
        const val = parseFactor();
        return tok.value === "-" ? -val : val;
      }
      return parsePrimary();
    }

    function parsePrimary() {
      const tok = peek();
      if (!tok) {
        throw new Error("Incomplete expression");
      }
      if (tok.type === "num") {
        consume();
        return tok.value;
      }
      if (tok.type === "op" && tok.value === "(") {
        consume();
        const inner = parseExpr();
        const close = peek();
        if (!close || close.type !== "op" || close.value !== ")") {
          throw new Error("Missing closing ')'");
        }
        consume();
        return inner;
      }
      throw new Error(`Unexpected "${tok.value}"`);
    }

    try {
      const result = parseExpr();
      if (pos < tokens.length) {
        return { ok: false, error: `Unexpected "${tokens[pos].value}"` };
      }
      if (!Number.isFinite(result)) {
        return { ok: false, error: "Result is not finite" };
      }
      return {
        ok: true,
        value: result,
        isExpression: /[+\-*/()]/.test(str),
      };
    } catch (err) {
      return { ok: false, error: err.message || "Invalid expression" };
    }
  }

  function toCents(amount) {
    return Math.round(amount * 100);
  }

  function formatMoney(cents, currencySymbol) {
    const sign = cents < 0 ? "-" : "";
    const abs = Math.abs(cents) / 100;
    const locale = currencySymbol === "₹" ? "en-IN" : "en-US";
    const formatted = abs.toLocaleString(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return currencySymbol ? `${sign}${currencySymbol}${formatted}` : `${sign}${formatted}`;
  }

  /**
   * Split totalCents among items [{ id, weight }] proportionally using integer math
   * so the shares always sum to totalCents exactly.
   */
  function allocateByWeights(totalCents, weightedItems) {
    const result = {};
    const positiveItems = weightedItems.filter((item) => item.weight > 0);
    const totalWeight = positiveItems.reduce((acc, item) => acc + item.weight, 0);

    if (totalWeight <= 0 || totalCents === 0) {
      weightedItems.forEach((item) => {
        result[item.id] = 0;
      });
      return result;
    }

    let allocated = 0;
    const remainders = [];

    weightedItems.forEach((item, index) => {
      if (item.weight <= 0) {
        result[item.id] = 0;
        return;
      }
      const exact = (totalCents * item.weight) / totalWeight;
      const base = Math.floor(exact);
      result[item.id] = base;
      allocated += base;
      remainders.push({ id: item.id, frac: exact - base, index });
    });

    let leftover = totalCents - allocated;
    remainders.sort((a, b) => b.frac - a.frac || a.index - b.index);
    for (let i = 0; i < leftover; i += 1) {
      const target = remainders[i % remainders.length];
      result[target.id] += 1;
    }

    return result;
  }

  function formatPct(pct) {
    if (pct == null || !Number.isFinite(pct)) return "";
    return String(Number(pct.toFixed(2)));
  }

  /**
   * Greedy integer-cent debt settlement shared by Basic and Advanced modes.
   */
  function runGreedySettlement(summary) {
    const balances = summary.map((s) => ({
      id: s.id,
      name: s.name,
      netCents: s.netCents,
    }));

    const transactions = [];
    while (balances.length >= 2) {
      balances.sort((a, b) => b.netCents - a.netCents);
      const maxCreditor = balances[0];
      const maxDebtor = balances[balances.length - 1];

      if (maxCreditor.netCents <= 0 || maxDebtor.netCents >= 0) {
        break;
      }

      const amountCents = Math.min(maxCreditor.netCents, -maxDebtor.netCents);
      if (amountCents <= 0) {
        break;
      }

      maxCreditor.netCents -= amountCents;
      maxDebtor.netCents += amountCents;

      transactions.push({
        fromId: maxDebtor.id,
        fromName: maxDebtor.name,
        toId: maxCreditor.id,
        toName: maxCreditor.name,
        amountCents,
      });
    }
    return transactions;
  }

  /**
   * Compute settlement for Basic mode (one total paid per person, one global split).
   */
  function computeBasicSettlement(basic) {
    const rows = (basic && Array.isArray(basic.rows) ? basic.rows : []).filter(
      (r) =>
        String(r.name || "").trim() !== "" ||
        String(r.amountExpr || "").trim() !== ""
    );
    const splitMode = basic && basic.splitMode === "custom" ? "custom" : "equal";
    const customSplits = (basic && basic.customSplits) || {};

    const rowDiagnostics = {};
    const issues = [];
    let grandTotalCents = 0;

    const people = rows.map((r, idx) => {
      const displayName = String(r.name || "").trim() || `Person ${idx + 1}`;
      const evalRes = evaluateExpression(r.amountExpr);
      const diag = {
        amountOk: evalRes.ok,
        amountError: evalRes.ok ? "" : evalRes.error,
        amountCents: 0,
        isExpression: Boolean(evalRes.isExpression),
      };

      if (!evalRes.ok) {
        issues.push(`${displayName}: ${evalRes.error}`);
      } else if (evalRes.value < 0) {
        diag.amountOk = false;
        diag.amountError = "Amount cannot be negative";
        issues.push(`${displayName}: Amount cannot be negative`);
      } else {
        diag.amountCents = toCents(evalRes.value);
        grandTotalCents += diag.amountCents;
      }

      rowDiagnostics[r.id] = diag;
      return { id: r.id, name: displayName, paidCents: diag.amountCents };
    });

    let shareById = {};
    let splitOk = true;
    let splitMessage = "";
    let customRowInfo = {};
    let customDiffCents = 0;

    if (splitMode === "equal") {
      const alloc = allocateByWeights(
        grandTotalCents,
        people.map((p) => ({ id: p.id, weight: 1 }))
      );
      shareById = alloc;
    } else {
      let hasRowError = false;
      let hasAmountDriver = false;
      let totalPct = 0;
      let assignedCents = 0;

      people.forEach((p) => {
        const entry = customSplits[p.id] || { mode: "percent", value: "" };
        const mode = entry.mode === "amount" ? "amount" : "percent";
        const rawVal = entry.value == null ? "" : String(entry.value);
        const res = evaluateExpression(rawVal);

        if (!res.ok || res.value < 0) {
          hasRowError = true;
          customRowInfo[p.id] = {
            mode,
            ok: false,
            error: !res.ok ? res.error : "Cannot be negative",
            cents: 0,
            pct: null,
          };
          return;
        }

        if (mode === "amount") {
          if (rawVal.trim() !== "") hasAmountDriver = true;
          const c = toCents(res.value);
          const pct = grandTotalCents > 0 ? (c / grandTotalCents) * 100 : null;
          assignedCents += c;
          if (pct != null) totalPct += pct;
          customRowInfo[p.id] = { mode, ok: true, error: "", cents: c, pct };
        } else {
          const pct = res.value;
          const c = Math.round((grandTotalCents * pct) / 100);
          assignedCents += c;
          totalPct += pct;
          customRowInfo[p.id] = { mode, ok: true, error: "", cents: c, pct };
        }
      });

      if (
        !hasRowError &&
        grandTotalCents > 0 &&
        !hasAmountDriver &&
        Math.abs(totalPct - 100) <= 0.05
      ) {
        const allocatedByPct = allocateByWeights(
          grandTotalCents,
          people.map((p) => ({
            id: p.id,
            weight: customRowInfo[p.id].pct || 0,
          }))
        );
        assignedCents = 0;
        people.forEach((p) => {
          customRowInfo[p.id].cents = allocatedByPct[p.id] || 0;
          assignedCents += customRowInfo[p.id].cents;
        });
      }

      customDiffCents = grandTotalCents - assignedCents;

      if (hasRowError) {
        splitOk = false;
        splitMessage = "Fix invalid custom split value";
        issues.push("Custom split: Fix invalid value");
      } else if (grandTotalCents > 0 && assignedCents !== grandTotalCents) {
        splitOk = false;
        splitMessage = "Custom split must equal the total spent";
        issues.push("Custom split: Doesn't match total spent");
      }

      if (splitOk) {
        people.forEach((p) => {
          shareById[p.id] = (customRowInfo[p.id] && customRowInfo[p.id].cents) || 0;
        });
      }
    }

    const summary = people.map((p) => {
      const shareCents = shareById[p.id] || 0;
      return {
        id: p.id,
        name: p.name,
        paidCents: p.paidCents,
        shareCents,
        netCents: splitOk ? p.paidCents - shareCents : 0,
      };
    });

    const transactions = splitOk ? runGreedySettlement(summary) : [];
    const avgCents =
      people.length > 0 ? Math.round(grandTotalCents / people.length) : 0;

    return {
      grandTotalCents,
      avgCents,
      summary,
      transactions,
      rowDiagnostics,
      customRowInfo,
      customDiffCents,
      splitOk,
      splitMessage,
      issues,
    };
  }

  /**
   * Compute per-person summary and minimal greedy settlement transfers in integer cents.
   */
  function computeSettlement(people, expenses) {
    const paidById = {};
    const shareById = {};
    people.forEach((p) => {
      paidById[p.id] = 0;
      shareById[p.id] = 0;
    });

    const expenseDiagnostics = {};
    const issues = [];
    let grandTotalCents = 0;

    expenses.forEach((exp, idx) => {
      const label = exp.note.trim() || `Expense #${idx + 1}`;
      const evalRes = evaluateExpression(exp.amountExpr);
      const diag = {
        amountOk: evalRes.ok,
        amountError: evalRes.ok ? "" : evalRes.error,
        amountCents: 0,
        isExpression: Boolean(evalRes.isExpression),
        splitOk: true,
        splitMessage: "",
        previewShares: {},
        customRowInfo: {},
      };

      if (!evalRes.ok) {
        issues.push(`${label}: ${evalRes.error}`);
        expenseDiagnostics[exp.id] = diag;
        return;
      }

      if (evalRes.value < 0) {
        diag.amountOk = false;
        diag.amountError = "Amount cannot be negative";
        issues.push(`${label}: Amount cannot be negative`);
        expenseDiagnostics[exp.id] = diag;
        return;
      }

      const amountCents = toCents(evalRes.value);
      diag.amountCents = amountCents;

      // Always evaluate custom split row previews even if amountCents === 0
      if (exp.splitMode === "custom") {
        const customSplits = exp.customSplits || {};
        const rowInfo = {};
        let hasRowError = false;
        let hasAmountDriver = false;
        let totalPct = 0;
        let assignedCents = 0;

        people.forEach((p) => {
          const entry = customSplits[p.id] || { mode: "percent", value: "" };
          const mode = entry.mode === "amount" ? "amount" : "percent";
          const rawVal = entry.value == null ? "" : String(entry.value);
          const res = evaluateExpression(rawVal);

          if (!res.ok || res.value < 0) {
            hasRowError = true;
            rowInfo[p.id] = {
              mode,
              ok: false,
              error: !res.ok ? res.error : "Cannot be negative",
              cents: 0,
              pct: null,
            };
            return;
          }

          if (mode === "amount") {
            if (rawVal.trim() !== "") hasAmountDriver = true;
            const c = toCents(res.value);
            const pct = amountCents > 0 ? (c / amountCents) * 100 : null;
            assignedCents += c;
            if (pct != null) totalPct += pct;
            rowInfo[p.id] = { mode, ok: true, error: "", cents: c, pct };
          } else {
            const pct = res.value;
            const c = Math.round((amountCents * pct) / 100);
            assignedCents += c;
            totalPct += pct;
            rowInfo[p.id] = { mode, ok: true, error: "", cents: c, pct };
          }
        });

        // Reconcile 1-cent rounding drift when driven purely by percentages summing to ~100%
        if (
          !hasRowError &&
          amountCents > 0 &&
          !hasAmountDriver &&
          Math.abs(totalPct - 100) <= 0.05
        ) {
          const allocatedByPct = allocateByWeights(
            amountCents,
            people.map((p) => ({
              id: p.id,
              weight: rowInfo[p.id].pct || 0,
            }))
          );
          assignedCents = 0;
          people.forEach((p) => {
            rowInfo[p.id].cents = allocatedByPct[p.id] || 0;
            assignedCents += rowInfo[p.id].cents;
          });
        }

        diag.customRowInfo = rowInfo;
        diag.customAssignedCents = assignedCents;
        diag.customDiffCents = amountCents - assignedCents;
        diag.customTotalPct = totalPct;

        if (amountCents === 0) {
          if (hasRowError) {
            diag.splitOk = false;
            diag.splitMessage = "Fix invalid custom split value";
            issues.push(`${label}: Invalid custom split value`);
          }
          expenseDiagnostics[exp.id] = diag;
          return;
        }

        if (!people.some((p) => p.id === exp.payerId)) {
          diag.splitOk = false;
          diag.splitMessage = "Select who paid for this expense";
          issues.push(`${label}: Select a valid payer`);
          expenseDiagnostics[exp.id] = diag;
          return;
        }

        if (hasRowError) {
          diag.splitOk = false;
          diag.splitMessage = "Fix invalid custom split value";
          issues.push(`${label}: Invalid custom split value`);
          expenseDiagnostics[exp.id] = diag;
          return;
        }

        if (assignedCents !== amountCents) {
          diag.splitOk = false;
          diag.splitMessage = "Custom split must equal the expense total";
          issues.push(`${label}: Custom split doesn't match total`);
          expenseDiagnostics[exp.id] = diag;
          return;
        }

        const allocated = {};
        people.forEach((p) => {
          allocated[p.id] = rowInfo[p.id].cents;
        });

        diag.previewShares = allocated;
        grandTotalCents += amountCents;
        paidById[exp.payerId] += amountCents;
        people.forEach((p) => {
          shareById[p.id] += allocated[p.id] || 0;
        });
        expenseDiagnostics[exp.id] = diag;
        return;
      }

      if (amountCents === 0) {
        expenseDiagnostics[exp.id] = diag;
        return;
      }

      if (!people.some((p) => p.id === exp.payerId)) {
        diag.splitOk = false;
        diag.splitMessage = "Select who paid for this expense";
        issues.push(`${label}: Select a valid payer`);
        expenseDiagnostics[exp.id] = diag;
        return;
      }

      const activeIds = people
        .map((p) => p.id)
        .filter((id) => exp.participants[id] !== false);
      if (activeIds.length === 0) {
        diag.splitOk = false;
        diag.splitMessage = "Select at least 1 person to split with";
        issues.push(`${label}: No participants selected`);
        expenseDiagnostics[exp.id] = diag;
        return;
      }
      const allocated = allocateByWeights(
        amountCents,
        people.map((p) => ({
          id: p.id,
          weight: exp.participants[p.id] !== false ? 1 : 0,
        }))
      );

      diag.previewShares = allocated;
      grandTotalCents += amountCents;
      paidById[exp.payerId] += amountCents;
      people.forEach((p) => {
        shareById[p.id] += allocated[p.id] || 0;
      });
      expenseDiagnostics[exp.id] = diag;
    });

    const summary = people.map((p) => {
      const paidCents = paidById[p.id];
      const shareCents = shareById[p.id];
      return {
        id: p.id,
        name: p.name,
        paidCents,
        shareCents,
        netCents: paidCents - shareCents,
      };
    });

    // Greedy settlement using integer cents (exact, terminates in <= n - 1 steps)
    const transactions = runGreedySettlement(summary);

    const avgCents =
      people.length > 0 ? Math.round(grandTotalCents / people.length) : 0;

    return {
      grandTotalCents,
      avgCents,
      summary,
      transactions,
      expenseDiagnostics,
      issues,
    };
  }

  // ---------------- DOM Controller (Browser Only) ----------------
  if (typeof document !== "undefined") {
    let nextId = 1;
    function uid(prefix) {
      nextId += 1;
      return `${prefix}_${Date.now().toString(36)}_${nextId}`;
    }

    const THEME_KEY = "contricalc_theme";
    const SUN_SVG =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
    const MOON_SVG =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
    const TRASH_SVG =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';

    function makeStarterBasicRows() {
      return [
        { id: uid("b"), name: "", amountExpr: "" },
        { id: uid("b"), name: "", amountExpr: "" },
      ];
    }

    function detectDefaultCurrency() {
      try {
        const tz =
          Intl.DateTimeFormat().resolvedOptions().timeZone || "";
        if (tz === "Asia/Kolkata" || tz === "Asia/Calcutta") return "₹";
        if (tz === "Europe/London") return "£";
        if (
          /^America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Detroit|Indiana|Kentucky|North_Dakota|Boise|Juneau|Sitka|Nome|Adak|Menominee)/.test(
            tz
          ) ||
          tz === "Pacific/Honolulu"
        ) {
          return "$";
        }
        if (
          /^Europe\/(Berlin|Paris|Madrid|Rome|Amsterdam|Brussels|Vienna|Dublin|Lisbon|Helsinki|Athens|Warsaw|Prague|Budapest|Stockholm|Copenhagen|Oslo|Zurich)/.test(
            tz
          )
        ) {
          if (
            /^Europe\/(Warsaw|Prague|Budapest|Stockholm|Copenhagen|Oslo|Zurich)/.test(
              tz
            )
          ) {
            return "";
          }
          return "€";
        }
      } catch (_) {}

      try {
        const langs =
          Array.isArray(navigator.languages) && navigator.languages.length > 0
            ? navigator.languages
            : [navigator.language || ""];
        for (let i = 0; i < langs.length; i += 1) {
          const lang = String(langs[i] || "").toUpperCase();
          if (lang.endsWith("-IN") || lang === "HI" || lang === "BN") return "₹";
          if (lang.endsWith("-GB") || lang.endsWith("-UK")) return "£";
          if (lang.endsWith("-US")) return "$";
          if (
            /-(DE|FR|ES|IT|NL|BE|AT|IE|PT|FI|GR|LU|EE|LV|LT|SK|SI|CY|MT|HR)$/.test(
              lang
            )
          ) {
            return "€";
          }
        }
      } catch (_) {}

      return "₹";
    }

    let state = {
      currency: detectDefaultCurrency(),
      mode: "basic",
      basicIsSample: false,
      advancedIsSample: false,
      basic: {
        rows: makeStarterBasicRows(),
        splitMode: "equal",
        customSplits: {},
      },
      people: [],
      expenses: [],
    };

    const uiState = {
      expandedExpenseIds: new Set(),
    };

    const els = {
      currencySelect: document.getElementById("currency-select"),
      resetBtn: document.getElementById("reset-btn"),
      themeToggle: document.getElementById("theme-toggle"),
      themeIcon: document.getElementById("theme-icon"),
      modeBasicBtn: document.getElementById("mode-basic-btn"),
      modeAdvancedBtn: document.getElementById("mode-advanced-btn"),
      modeCaption: document.getElementById("mode-caption"),
      basicPanel: document.getElementById("basic-panel"),
      advancedPanel: document.getElementById("advanced-panel"),
      basicPeopleCount: document.getElementById("basic-people-count"),
      basicAddRowBtn: document.getElementById("basic-add-row-btn"),
      basicRowsList: document.getElementById("basic-rows-list"),
      basicTrySampleBtn: document.getElementById("basic-try-sample-btn"),
      basicSplitEqualBtn: document.getElementById("basic-split-equal-btn"),
      basicSplitCustomBtn: document.getElementById("basic-split-custom-btn"),
      basicSplitBody: document.getElementById("basic-split-body"),
      sampleBanner: document.getElementById("sample-banner"),
      startFreshBtn: document.getElementById("start-fresh-btn"),
      addPersonForm: document.getElementById("add-person-form"),
      personNameInput: document.getElementById("person-name-input"),
      peopleCount: document.getElementById("people-count"),
      peopleList: document.getElementById("people-list"),
      addExpenseBtn: document.getElementById("add-expense-btn"),
      expensesList: document.getElementById("expenses-list"),
      expensesEmpty: document.getElementById("expenses-empty"),
      copyPlanBtn: document.getElementById("copy-plan-btn"),
      copyPlanLabel: document.getElementById("copy-plan-label"),
      shareImageBtn: document.getElementById("share-image-btn"),
      shareImageLabel: document.getElementById("share-image-label"),
      statTotal: document.getElementById("stat-total"),
      statPeople: document.getElementById("stat-people"),
      statAvg: document.getElementById("stat-avg"),
      settlementAlerts: document.getElementById("settlement-alerts"),
      settlementList: document.getElementById("settlement-list"),
      summaryTbody: document.getElementById("summary-tbody"),
    };

    function createExpense(overrides) {
      const participants = {};
      const customSplits = {};
      state.people.forEach((p) => {
        participants[p.id] = true;
        customSplits[p.id] = { mode: "percent", value: "" };
      });
      return Object.assign(
        {
          id: uid("exp"),
          note: "",
          payerId: state.people[0] ? state.people[0].id : "",
          amountExpr: "",
          splitMode: "equal",
          participants,
          customSplits,
        },
        overrides || {}
      );
    }

    function saveState() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch (_) {
        // Ignore storage quota / privacy mode errors
      }
    }

    function loadState() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.people) && Array.isArray(parsed.expenses)) {
          const migratedExpenses = parsed.expenses.map((exp) => {
            const customSplits = exp.customSplits || {};
            parsed.people.forEach((p) => {
              if (!customSplits[p.id]) {
                if (exp.splitMode === "exact" && exp.exactAmounts && exp.exactAmounts[p.id]) {
                  customSplits[p.id] = { mode: "amount", value: exp.exactAmounts[p.id] };
                } else {
                  customSplits[p.id] = { mode: "percent", value: "" };
                }
              }
            });
            return {
              id: exp.id || uid("exp"),
              note: exp.note || "",
              payerId: exp.payerId || (parsed.people[0] ? parsed.people[0].id : ""),
              amountExpr: exp.amountExpr || "",
              splitMode: exp.splitMode === "equal" ? "equal" : "custom",
              participants: exp.participants || {},
              customSplits,
            };
          });
          const basicRows =
            parsed.basic && Array.isArray(parsed.basic.rows) && parsed.basic.rows.length > 0
              ? parsed.basic.rows
              : makeStarterBasicRows();
          state = {
            currency: typeof parsed.currency === "string" ? parsed.currency : "₹",
            mode: parsed.mode === "advanced" ? "advanced" : "basic",
            basicIsSample: Boolean(parsed.basicIsSample),
            advancedIsSample:
              parsed.advancedIsSample !== undefined
                ? Boolean(parsed.advancedIsSample)
                : Boolean(parsed.isSample),
            basic: {
              rows: basicRows,
              splitMode:
                parsed.basic && parsed.basic.splitMode === "custom" ? "custom" : "equal",
              customSplits:
                parsed.basic && parsed.basic.customSplits
                  ? parsed.basic.customSplits
                  : {},
            },
            people: parsed.people,
            expenses: migratedExpenses,
          };
          return true;
        }
      } catch (_) {
        // Ignore invalid stored state
      }
      return false;
    }

    function syncExpenseMembers(personId) {
      state.expenses.forEach((exp) => {
        if (!exp.participants) exp.participants = {};
        if (!exp.customSplits) exp.customSplits = {};
        if (exp.participants[personId] === undefined) {
          exp.participants[personId] = true;
        }
        if (!exp.customSplits[personId]) {
          exp.customSplits[personId] = { mode: "percent", value: "" };
        }
      });
    }

    function addPeopleFromInput(raw) {
      const names = raw
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean);
      if (names.length === 0) return;

      const existing = new Set(state.people.map((p) => p.name.toLowerCase()));
      names.forEach((name) => {
        if (existing.has(name.toLowerCase())) return;
        existing.add(name.toLowerCase());
        const person = { id: uid("p"), name };
        state.people.push(person);
        syncExpenseMembers(person.id);
      });

      if (state.people.length >= 2 && state.expenses.length === 0) {
        state.expenses.push(createExpense());
      } else {
        state.expenses.forEach((exp) => {
          if (!exp.payerId && state.people[0]) {
            exp.payerId = state.people[0].id;
          }
        });
      }

      saveState();
      renderAll();
    }

    function removePerson(personId) {
      state.people = state.people.filter((p) => p.id !== personId);
      state.expenses.forEach((exp) => {
        if (exp.payerId === personId) {
          exp.payerId = state.people[0] ? state.people[0].id : "";
        }
        delete exp.participants[personId];
        if (exp.customSplits) {
          delete exp.customSplits[personId];
        }
      });
      saveState();
      renderAll();
    }

    function seedCustomEqual(exp, useActiveOnly) {
      if (!exp.customSplits) exp.customSplits = {};
      const evalRes = evaluateExpression(exp.amountExpr);
      const totalCents = evalRes.ok && evalRes.value > 0 ? toCents(evalRes.value) : 0;
      const weights = state.people.map((p) => ({
        id: p.id,
        weight: !useActiveOnly || exp.participants[p.id] !== false ? 1 : 0,
      }));

      if (totalCents > 0) {
        const alloc = allocateByWeights(totalCents, weights);
        state.people.forEach((p) => {
          const c = alloc[p.id] || 0;
          exp.customSplits[p.id] = {
            mode: "amount",
            value: c > 0 ? (c / 100).toFixed(2) : "",
          };
        });
      } else {
        const allocPct = allocateByWeights(10000, weights);
        state.people.forEach((p) => {
          const bps = allocPct[p.id] || 0;
          exp.customSplits[p.id] = {
            mode: "percent",
            value: bps > 0 ? formatPct(bps / 100) : "",
          };
        });
      }
    }

    function loadSampleData() {
      const amit = { id: "p_sample_1", name: "Amit" };
      const niloy = { id: "p_sample_2", name: "Niloy" };
      const sourav = { id: "p_sample_3", name: "Sourav" };
      const arka = { id: "p_sample_4", name: "Arka" };

      state.people = [amit, niloy, sourav, arka];
      state.expenses = [
        {
          id: "exp_sample_1",
          note: "Dinner + Drinks",
          payerId: amit.id,
          amountExpr: "1200+400",
          splitMode: "equal",
          participants: {
            [amit.id]: true,
            [niloy.id]: true,
            [sourav.id]: true,
            [arka.id]: true,
          },
          customSplits: {
            [amit.id]: { mode: "percent", value: "" },
            [niloy.id]: { mode: "percent", value: "" },
            [sourav.id]: { mode: "percent", value: "" },
            [arka.id]: { mode: "percent", value: "" },
          },
        },
        {
          id: "exp_sample_2",
          note: "Cab (without Arka)",
          payerId: niloy.id,
          amountExpr: "300+150",
          splitMode: "equal",
          participants: {
            [amit.id]: true,
            [niloy.id]: true,
            [sourav.id]: true,
            [arka.id]: false,
          },
          customSplits: {
            [amit.id]: { mode: "percent", value: "" },
            [niloy.id]: { mode: "percent", value: "" },
            [sourav.id]: { mode: "percent", value: "" },
            [arka.id]: { mode: "percent", value: "" },
          },
        },
      ];
      uiState.expandedExpenseIds.clear();
      uiState.expandedExpenseIds.add("exp_sample_2");
      state.advancedIsSample = true;
      saveState();
      renderAll();
    }

    function loadBasicSampleData() {
      state.basic = {
        rows: [
          { id: "b_sample_1", name: "Amit", amountExpr: "1200+400" },
          { id: "b_sample_2", name: "Niloy", amountExpr: "300+150" },
          { id: "b_sample_3", name: "Sourav", amountExpr: "0" },
          { id: "b_sample_4", name: "Arka", amountExpr: "0" },
        ],
        splitMode: "equal",
        customSplits: {},
      };
      state.basicIsSample = true;
      saveState();
      renderAll();
    }

    function clearCurrentModeData() {
      if (state.mode === "basic") {
        state.basic = {
          rows: makeStarterBasicRows(),
          splitMode: "equal",
          customSplits: {},
        };
        state.basicIsSample = false;
      } else {
        state.people = [];
        state.expenses = [];
        state.advancedIsSample = false;
        uiState.expandedExpenseIds.clear();
      }
      saveState();
      renderAll();
    }

    function currentModeHasData() {
      if (state.mode === "basic") {
        return state.basic.rows.some(
          (r) =>
            String(r.name || "").trim() !== "" ||
            String(r.amountExpr || "").trim() !== ""
        );
      }
      return state.people.length > 0 || state.expenses.length > 0;
    }

    function currentModeIsSample() {
      return state.mode === "basic" ? state.basicIsSample : state.advancedIsSample;
    }

    function createOperatorBar(inputEl) {
      const opBar = document.createElement("div");
      opBar.className = "math-keypad-bar";
      opBar.setAttribute("aria-label", "Quick math operators");
      [
        { label: "+", value: "+" },
        { label: "−", value: "-" },
        { label: "×", value: "*" },
        { label: "÷", value: "/" },
        { label: "(", value: "(" },
        { label: ")", value: ")" },
      ].forEach((op) => {
        const opBtn = document.createElement("button");
        opBtn.type = "button";
        opBtn.className = "math-op-btn";
        opBtn.textContent = op.label;
        opBtn.setAttribute("aria-label", `Insert ${op.value}`);
        opBtn.addEventListener("pointerdown", (e) => e.preventDefault());
        opBtn.addEventListener("mousedown", (e) => e.preventDefault());
        opBtn.addEventListener("click", () => insertAtCursor(inputEl, op.value));
        opBar.appendChild(opBtn);
      });
      return opBar;
    }

    function seedBasicCustomEqual() {
      const activeRows = state.basic.rows.filter(
        (r) =>
          String(r.name || "").trim() !== "" ||
          String(r.amountExpr || "").trim() !== ""
      );
      let grandTotalCents = 0;
      activeRows.forEach((r) => {
        const res = evaluateExpression(r.amountExpr);
        if (res.ok && res.value > 0) grandTotalCents += toCents(res.value);
      });
      const weights = activeRows.map((r) => ({ id: r.id, weight: 1 }));
      state.basic.customSplits = {};
      if (grandTotalCents > 0) {
        const alloc = allocateByWeights(grandTotalCents, weights);
        activeRows.forEach((r) => {
          const c = alloc[r.id] || 0;
          state.basic.customSplits[r.id] = {
            mode: "amount",
            value: c > 0 ? (c / 100).toFixed(2) : "",
          };
        });
      } else {
        const allocPct = allocateByWeights(10000, weights);
        activeRows.forEach((r) => {
          const bps = allocPct[r.id] || 0;
          state.basic.customSplits[r.id] = {
            mode: "percent",
            value: bps > 0 ? formatPct(bps / 100) : "",
          };
        });
      }
    }

    function renderBasicMode(calc) {
      const activeRows = state.basic.rows.filter(
        (r) =>
          String(r.name || "").trim() !== "" ||
          String(r.amountExpr || "").trim() !== ""
      );
      if (els.basicPeopleCount) {
        els.basicPeopleCount.textContent = String(activeRows.length);
      }
      if (els.basicTrySampleBtn) {
        els.basicTrySampleBtn.hidden = activeRows.length > 0;
      }

      if (els.basicRowsList) {
        els.basicRowsList.innerHTML = "";
        const placeholders = ["Amit", "Niloy", "Sourav", "Arka"];
        state.basic.rows.forEach((row, idx) => {
          const diag = calc.rowDiagnostics[row.id] || {
            amountOk: true,
            amountCents: 0,
            isExpression: false,
          };

          const rowEl = document.createElement("div");
          rowEl.className = "basic-row";

          const nameCol = document.createElement("div");
          nameCol.className = "basic-name-col";
          const nameLabel = document.createElement("label");
          nameLabel.className = "basic-field-label";
          nameLabel.textContent = "Name";
          const nameInput = document.createElement("input");
          nameInput.type = "text";
          nameInput.className = "input";
          nameInput.placeholder = `e.g. ${placeholders[idx % placeholders.length]}`;
          nameInput.maxLength = 40;
          nameInput.value = row.name;
          nameInput.setAttribute("aria-label", `Person ${idx + 1} name`);
          nameInput.addEventListener("input", (e) => {
            row.name = e.target.value;
            saveState();
            const latest = updateResultsOnly();
            syncBasicCustomRowsIfNeeded(latest);
            refreshBasicDiagnosticsInPlace(latest);
          });
          nameCol.appendChild(nameLabel);
          nameCol.appendChild(nameInput);

          const amtWrap = document.createElement("div");
          amtWrap.className = "amount-wrap";
          const amtLabel = document.createElement("label");
          amtLabel.className = "basic-field-label";
          amtLabel.textContent = "Total Paid";

          const amtInput = document.createElement("input");
          amtInput.type = "text";
          amtInput.className = "input" + (!diag.amountOk ? " input-error" : "");
          amtInput.placeholder = "0.00 or 500+250";
          amtInput.value = row.amountExpr;
          amtInput.setAttribute("inputmode", "decimal");
          amtInput.setAttribute("autocomplete", "off");
          amtInput.setAttribute("enterkeyhint", "done");
          amtInput.setAttribute("aria-label", `Person ${idx + 1} total paid`);
          amtInput.dataset.basicAmtFor = row.id;

          const previewEl = document.createElement("div");
          previewEl.className = "amount-preview";
          previewEl.dataset.basicPreviewFor = row.id;

          amtInput.addEventListener("input", (e) => {
            row.amountExpr = e.target.value;
            saveState();
            const latest = updateResultsOnly();
            syncBasicCustomRowsIfNeeded(latest);
            refreshBasicDiagnosticsInPlace(latest);
          });

          amtWrap.appendChild(amtLabel);
          amtWrap.appendChild(amtInput);
          amtWrap.appendChild(createOperatorBar(amtInput));
          amtWrap.appendChild(previewEl);

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "basic-row-del";
          delBtn.setAttribute("aria-label", `Remove row ${idx + 1}`);
          delBtn.textContent = "×";
          delBtn.addEventListener("click", () => {
            state.basic.rows = state.basic.rows.filter((r) => r.id !== row.id);
            delete state.basic.customSplits[row.id];
            if (state.basic.rows.length === 0) {
              state.basic.rows = makeStarterBasicRows();
            }
            saveState();
            renderAll();
          });

          rowEl.appendChild(nameCol);
          rowEl.appendChild(amtWrap);
          rowEl.appendChild(delBtn);
          els.basicRowsList.appendChild(rowEl);
        });
      }

      if (els.basicSplitEqualBtn && els.basicSplitCustomBtn) {
        els.basicSplitEqualBtn.classList.toggle(
          "active",
          state.basic.splitMode === "equal"
        );
        els.basicSplitCustomBtn.classList.toggle(
          "active",
          state.basic.splitMode === "custom"
        );
      }

      renderBasicSplitBody(activeRows, calc);
      refreshBasicDiagnosticsInPlace(calc);
    }

    function syncBasicCustomRowsIfNeeded(calc) {
      if (state.basic.splitMode !== "custom" || !els.basicSplitBody) return;
      const activeRows = state.basic.rows.filter(
        (r) =>
          String(r.name || "").trim() !== "" ||
          String(r.amountExpr || "").trim() !== ""
      );
      const renderedCount = els.basicSplitBody.querySelectorAll(
        ".custom-split-row"
      ).length;
      if (activeRows.length !== renderedCount) {
        renderBasicSplitBody(activeRows, calc);
      }
    }

    function renderBasicSplitBody(activeRows, calc) {
      if (!els.basicSplitBody) return;
      els.basicSplitBody.innerHTML = "";

      if (state.basic.splitMode === "equal") {
        const p = document.createElement("p");
        p.className = "basic-equal-note";
        p.textContent =
          "Total spent is split equally among everyone listed above.";
        els.basicSplitBody.appendChild(p);
        return;
      }

      if (activeRows.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.innerHTML = "<p>Add names or amounts above to customize splits.</p>";
        els.basicSplitBody.appendChild(empty);
        return;
      }

      const list = document.createElement("div");
      list.className = "custom-split-list";

      activeRows.forEach((row, idx) => {
        if (!state.basic.customSplits[row.id]) {
          state.basic.customSplits[row.id] = { mode: "percent", value: "" };
        }
        const entry = state.basic.customSplits[row.id];
        const info = (calc.customRowInfo && calc.customRowInfo[row.id]) || {
          mode: entry.mode,
          ok: true,
          cents: 0,
          pct: null,
        };
        const displayName = String(row.name || "").trim() || `Person ${idx + 1}`;

        const rEl = document.createElement("div");
        rEl.className = "custom-split-row";

        const nameSpan = document.createElement("span");
        nameSpan.className = "custom-split-name";
        nameSpan.dataset.basicSplitNameFor = row.id;
        nameSpan.textContent = displayName;

        const dualGroup = document.createElement("div");
        dualGroup.className = "dual-input-group";

        const pctWrap = document.createElement("div");
        pctWrap.className = "unit-field";
        pctWrap.dataset.basicPctWrapFor = row.id;

        const pctInput = document.createElement("input");
        pctInput.type = "text";
        pctInput.className = "unit-input unit-input-pct";
        pctInput.placeholder = "0";
        pctInput.setAttribute("inputmode", "decimal");
        pctInput.setAttribute("autocomplete", "off");
        pctInput.setAttribute("aria-label", `${displayName} percentage`);
        pctInput.dataset.basicPctInputFor = row.id;
        pctInput.value =
          entry.mode === "percent"
            ? entry.value
            : info.ok && String(entry.value || "").trim() !== "" && info.pct != null
              ? formatPct(info.pct)
              : "";

        const pctSym = document.createElement("span");
        pctSym.className = "unit-symbol";
        pctSym.textContent = "%";
        pctWrap.appendChild(pctInput);
        pctWrap.appendChild(pctSym);

        const linkIcon = document.createElement("span");
        linkIcon.className = "dual-link-icon";
        linkIcon.setAttribute("aria-hidden", "true");
        linkIcon.textContent = "↔";

        const amtWrap = document.createElement("div");
        amtWrap.className = "unit-field";
        amtWrap.dataset.basicAmtWrapFor = row.id;

        const amtSym = document.createElement("span");
        amtSym.className = "unit-symbol";
        amtSym.textContent = state.currency || "#";

        const amtInput = document.createElement("input");
        amtInput.type = "text";
        amtInput.className = "unit-input unit-input-amt";
        amtInput.placeholder = "0.00";
        amtInput.setAttribute("inputmode", "decimal");
        amtInput.setAttribute("autocomplete", "off");
        amtInput.setAttribute("aria-label", `${displayName} amount`);
        amtInput.dataset.basicCustomAmtFor = row.id;
        amtInput.value =
          entry.mode === "amount"
            ? entry.value
            : info.ok && String(entry.value || "").trim() !== ""
              ? (info.cents / 100).toFixed(2)
              : "";

        amtWrap.appendChild(amtSym);
        amtWrap.appendChild(amtInput);

        pctInput.addEventListener("input", (e) => {
          state.basic.customSplits[row.id] = {
            mode: "percent",
            value: e.target.value,
          };
          saveState();
          const latest = updateResultsOnly();
          refreshBasicDiagnosticsInPlace(latest);
        });

        amtInput.addEventListener("input", (e) => {
          state.basic.customSplits[row.id] = {
            mode: "amount",
            value: e.target.value,
          };
          saveState();
          const latest = updateResultsOnly();
          refreshBasicDiagnosticsInPlace(latest);
        });

        dualGroup.appendChild(pctWrap);
        dualGroup.appendChild(linkIcon);
        dualGroup.appendChild(amtWrap);
        rEl.appendChild(nameSpan);
        rEl.appendChild(dualGroup);
        list.appendChild(rEl);
      });

      els.basicSplitBody.appendChild(list);

      const statusBar = document.createElement("div");
      statusBar.className = "split-status-bar";
      statusBar.id = "basic-split-status";

      const msgEl = document.createElement("span");
      msgEl.className = "split-status-msg";
      msgEl.id = "basic-split-msg";
      statusBar.appendChild(msgEl);

      const actions = document.createElement("div");
      actions.className = "split-helper-actions";

      const splitRestBtn = document.createElement("button");
      splitRestBtn.type = "button";
      splitRestBtn.className = "btn btn-secondary btn-sm";
      splitRestBtn.id = "basic-split-rest-btn";
      splitRestBtn.textContent = "Split Rest";
      splitRestBtn.addEventListener("click", () => {
        const latest = computeBasicSettlement(state.basic);
        if (!latest.grandTotalCents || latest.customDiffCents <= 0) return;
        const emptyRows = state.basic.rows.filter((r) => {
          const isActive =
            String(r.name || "").trim() !== "" ||
            String(r.amountExpr || "").trim() !== "";
          if (!isActive) return false;
          const entry = state.basic.customSplits[r.id];
          const val = entry && String(entry.value || "").trim();
          return !val || val === "0" || val === "0.00";
        });
        if (emptyRows.length === 0) return;
        const restAlloc = allocateByWeights(
          latest.customDiffCents,
          emptyRows.map((r) => ({ id: r.id, weight: 1 }))
        );
        emptyRows.forEach((r) => {
          state.basic.customSplits[r.id] = {
            mode: "amount",
            value: ((restAlloc[r.id] || 0) / 100).toFixed(2),
          };
        });
        saveState();
        renderAll();
      });

      const equalBtn = document.createElement("button");
      equalBtn.type = "button";
      equalBtn.className = "btn btn-secondary btn-sm";
      equalBtn.textContent = "Split Equally";
      equalBtn.addEventListener("click", () => {
        seedBasicCustomEqual();
        saveState();
        renderAll();
      });

      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "btn btn-ghost btn-sm";
      clearBtn.textContent = "Clear";
      clearBtn.addEventListener("click", () => {
        state.basic.customSplits = {};
        saveState();
        renderAll();
      });

      actions.appendChild(splitRestBtn);
      actions.appendChild(equalBtn);
      actions.appendChild(clearBtn);
      statusBar.appendChild(actions);
      els.basicSplitBody.appendChild(statusBar);
    }

    function refreshBasicDiagnosticsInPlace(calc) {
      if (!els.basicRowsList) return;

      const activeRows = state.basic.rows.filter(
        (r) =>
          String(r.name || "").trim() !== "" ||
          String(r.amountExpr || "").trim() !== ""
      );
      if (els.basicPeopleCount) {
        els.basicPeopleCount.textContent = String(activeRows.length);
      }
      if (els.basicTrySampleBtn) {
        els.basicTrySampleBtn.hidden = activeRows.length > 0;
      }

      state.basic.rows.forEach((row, idx) => {
        const diag = calc.rowDiagnostics[row.id];
        const amtInput = els.basicRowsList.querySelector(
          `[data-basic-amt-for="${row.id}"]`
        );
        const previewEl = els.basicRowsList.querySelector(
          `[data-basic-preview-for="${row.id}"]`
        );
        if (amtInput) {
          amtInput.classList.toggle("input-error", Boolean(diag && !diag.amountOk));
        }
        if (previewEl) {
          previewEl.classList.remove("error", "valid-expr");
          if (diag && !diag.amountOk) {
            previewEl.classList.add("error");
            previewEl.textContent = diag.amountError;
          } else if (
            diag &&
            diag.isExpression &&
            String(row.amountExpr || "").trim() !== ""
          ) {
            previewEl.classList.add("valid-expr");
            previewEl.textContent = `= ${formatMoney(diag.amountCents, state.currency)}`;
          } else {
            previewEl.textContent = "";
          }
        }

        if (els.basicSplitBody) {
          const nameSpan = els.basicSplitBody.querySelector(
            `[data-basic-split-name-for="${row.id}"]`
          );
          if (nameSpan) {
            nameSpan.textContent = String(row.name || "").trim() || `Person ${idx + 1}`;
          }
        }
      });

      if (state.basic.splitMode === "custom" && els.basicSplitBody) {
        activeRows.forEach((row) => {
          const entry = state.basic.customSplits[row.id] || {
            mode: "percent",
            value: "",
          };
          const info = calc.customRowInfo && calc.customRowInfo[row.id];
          const pctWrap = els.basicSplitBody.querySelector(
            `[data-basic-pct-wrap-for="${row.id}"]`
          );
          const amtWrap = els.basicSplitBody.querySelector(
            `[data-basic-amt-wrap-for="${row.id}"]`
          );
          const pctInput = els.basicSplitBody.querySelector(
            `[data-basic-pct-input-for="${row.id}"]`
          );
          const amtInput = els.basicSplitBody.querySelector(
            `[data-basic-custom-amt-for="${row.id}"]`
          );
          if (!info || !pctWrap || !amtWrap || !pctInput || !amtInput) return;

          const hasVal = String(entry.value || "").trim() !== "";
          pctWrap.classList.toggle("is-driver", hasVal && entry.mode === "percent");
          amtWrap.classList.toggle("is-driver", hasVal && entry.mode === "amount");
          pctWrap.classList.toggle("has-row-error", !info.ok && entry.mode === "percent");
          amtWrap.classList.toggle("has-row-error", !info.ok && entry.mode === "amount");

          if (entry.mode === "percent") {
            amtInput.value =
              info.ok && hasVal ? (info.cents / 100).toFixed(2) : "";
          } else {
            pctInput.value =
              info.ok && hasVal && info.pct != null ? formatPct(info.pct) : "";
          }
        });

        const msgEl = document.getElementById("basic-split-msg");
        const restBtn = document.getElementById("basic-split-rest-btn");
        if (restBtn) {
          const hasEmpty = activeRows.some((r) => {
            const entry = state.basic.customSplits[r.id];
            const val = entry && String(entry.value || "").trim();
            return !val || val === "0" || val === "0.00";
          });
          restBtn.hidden = !(
            calc.grandTotalCents > 0 &&
            calc.customDiffCents > 0 &&
            hasEmpty
          );
        }
        if (msgEl) {
          msgEl.classList.remove("status-ok", "status-bad");
          if (!calc.splitOk) {
            msgEl.classList.add("status-bad");
            if (calc.grandTotalCents > 0 && typeof calc.customDiffCents === "number") {
              const label = calc.customDiffCents > 0 ? "Remaining" : "Over by";
              const diffPct = formatPct(
                (Math.abs(calc.customDiffCents) / calc.grandTotalCents) * 100
              );
              msgEl.textContent = `${label}: ${formatMoney(
                Math.abs(calc.customDiffCents),
                state.currency
              )} (${diffPct}%)`;
            } else {
              msgEl.textContent = calc.splitMessage;
            }
          } else if (calc.grandTotalCents > 0) {
            msgEl.classList.add("status-ok");
            msgEl.textContent = "Split balanced (100%) ✓";
          } else {
            msgEl.textContent = "Enter amounts above, or set %";
          }
        }
      }
    }

    function getEffectiveTheme() {
      const explicit = document.documentElement.getAttribute("data-theme");
      if (explicit === "dark" || explicit === "light") return explicit;
      return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
    }

    function updateThemeButton() {
      if (!els.themeToggle || !els.themeIcon) return;
      const current = getEffectiveTheme();
      const next = current === "dark" ? "light" : "dark";
      els.themeIcon.innerHTML = current === "dark" ? SUN_SVG : MOON_SVG;
      els.themeToggle.setAttribute("aria-label", `Switch to ${next} theme`);
      els.themeToggle.setAttribute("title", `Switch to ${next} theme`);
    }

    function insertAtCursor(inputEl, text) {
      const start =
        typeof inputEl.selectionStart === "number"
          ? inputEl.selectionStart
          : inputEl.value.length;
      const end =
        typeof inputEl.selectionEnd === "number"
          ? inputEl.selectionEnd
          : inputEl.value.length;
      const before = inputEl.value.slice(0, start);
      const after = inputEl.value.slice(end);
      inputEl.value = before + text + after;
      const newPos = start + text.length;
      if (typeof inputEl.setSelectionRange === "function") {
        inputEl.setSelectionRange(newPos, newPos);
      }
      inputEl.focus();
      inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    }

    function escapeHtml(text) {
      const div = document.createElement("div");
      div.textContent = text;
      return div.innerHTML;
    }

    function getSplitBadgeText(exp) {
      const total = state.people.length;
      if (exp.splitMode === "equal") {
        const active = state.people.filter((p) => exp.participants[p.id] !== false).length;
        return {
          text: `${active}/${total} Equal`,
          custom: active !== total,
        };
      }
      return { text: "Custom (% / Amt)", custom: true };
    }

    function renderPeople() {
      els.peopleCount.textContent = String(state.people.length);
      els.peopleList.innerHTML = "";

      state.people.forEach((person) => {
        const chip = document.createElement("span");
        chip.className = "person-chip";
        chip.innerHTML = `<span>${escapeHtml(person.name)}</span>`;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "chip-remove";
        btn.setAttribute("aria-label", `Remove ${person.name}`);
        btn.textContent = "×";
        btn.addEventListener("click", () => removePerson(person.id));

        chip.appendChild(btn);
        els.peopleList.appendChild(chip);
      });

      els.addExpenseBtn.disabled = state.people.length === 0;
      els.addExpenseBtn.hidden = state.people.length === 0;
    }

    function renderExpenses(calc) {
      els.expensesList.innerHTML = "";
      const hasPeople = state.people.length > 0;
      const hasExpenses = state.expenses.length > 0;

      els.expensesEmpty.style.display = hasPeople && hasExpenses ? "none" : "block";
      if (!hasPeople) {
        els.expensesEmpty.innerHTML =
          '<p>Add at least 2 people above, then record who paid what.</p>';
        const tryBtn = document.createElement("button");
        tryBtn.type = "button";
        tryBtn.className = "btn btn-secondary btn-sm empty-action-btn";
        tryBtn.textContent = "Try a sample trip";
        tryBtn.addEventListener("click", loadSampleData);
        els.expensesEmpty.appendChild(tryBtn);
        return;
      }
      if (!hasExpenses) {
        els.expensesEmpty.innerHTML =
          '<p>No expenses yet. Click <strong>+ Add Expense</strong> to begin.</p>';
        return;
      }

      state.expenses.forEach((exp, idx) => {
        const diag = calc.expenseDiagnostics[exp.id] || {
          amountOk: true,
          amountCents: 0,
          splitOk: true,
          previewShares: {},
        };
        const isExpanded = uiState.expandedExpenseIds.has(exp.id);
        const card = document.createElement("div");
        card.className =
          "expense-card" + (!diag.amountOk || !diag.splitOk ? " has-error" : "");
        card.dataset.expenseId = exp.id;

        // Top row: optional note + delete
        const topRow = document.createElement("div");
        topRow.className = "expense-row-top";

        const noteInput = document.createElement("input");
        noteInput.type = "text";
        noteInput.className = "input expense-note";
        noteInput.placeholder = `Expense #${idx + 1} (optional, e.g. Dinner)`;
        noteInput.value = exp.note;
        noteInput.maxLength = 60;
        noteInput.addEventListener("input", (e) => {
          exp.note = e.target.value;
          saveState();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn btn-icon-danger";
        delBtn.setAttribute("aria-label", `Delete expense ${idx + 1}`);
        delBtn.innerHTML = TRASH_SVG;
        delBtn.addEventListener("click", () => {
          state.expenses = state.expenses.filter((item) => item.id !== exp.id);
          uiState.expandedExpenseIds.delete(exp.id);
          saveState();
          renderAll();
        });

        topRow.appendChild(noteInput);
        topRow.appendChild(delBtn);

        // Paid by + Amount row
        const payRow = document.createElement("div");
        payRow.className = "expense-pay-row";
        payRow.style.marginTop = "8px";

        const payerCol = document.createElement("div");
        const payerLabel = document.createElement("label");
        payerLabel.className = "field-label";
        payerLabel.textContent = "Paid by";
        const payerSelect = document.createElement("select");
        payerSelect.className = "select";
        state.people.forEach((p) => {
          const opt = document.createElement("option");
          opt.value = p.id;
          opt.textContent = p.name;
          if (p.id === exp.payerId) opt.selected = true;
          payerSelect.appendChild(opt);
        });
        payerSelect.addEventListener("change", (e) => {
          exp.payerId = e.target.value;
          saveState();
          updateResultsOnly();
        });
        payerCol.appendChild(payerLabel);
        payerCol.appendChild(payerSelect);

        const amtCol = document.createElement("div");
        amtCol.className = "amount-wrap";
        const amtLabel = document.createElement("label");
        amtLabel.className = "field-label";
        amtLabel.textContent = "Amount (or math like 100+5*10)";
        const amtInput = document.createElement("input");
        amtInput.type = "text";
        amtInput.className = "input" + (!diag.amountOk ? " input-error" : "");
        amtInput.placeholder = "0.00 or 500+250";
        amtInput.value = exp.amountExpr;
        amtInput.setAttribute("inputmode", "decimal");
        amtInput.setAttribute("autocomplete", "off");
        amtInput.setAttribute("enterkeyhint", "done");

        const opBar = createOperatorBar(amtInput);

        const previewEl = document.createElement("div");
        previewEl.className = "amount-preview";
        previewEl.dataset.previewFor = exp.id;

        amtInput.addEventListener("input", (e) => {
          exp.amountExpr = e.target.value;
          saveState();
          const latest = updateResultsOnly();
          const latestDiag = latest.expenseDiagnostics[exp.id];
          amtInput.classList.toggle("input-error", Boolean(latestDiag && !latestDiag.amountOk));
          refreshExpenseDiagnosticsInPlace(exp.id, latest);
        });

        amtCol.appendChild(amtLabel);
        amtCol.appendChild(amtInput);
        amtCol.appendChild(opBar);
        amtCol.appendChild(previewEl);

        payRow.appendChild(payerCol);
        payRow.appendChild(amtCol);

        // Footer bar with Split toggle pill
        const footerBar = document.createElement("div");
        footerBar.className = "expense-footer-bar";

        const badge = getSplitBadgeText(exp);
        const splitBtn = document.createElement("button");
        splitBtn.type = "button";
        splitBtn.className = "split-toggle-btn" + (badge.custom ? " is-custom" : "");
        splitBtn.dataset.splitBtnFor = exp.id;
        splitBtn.innerHTML = `<span>Split: ${escapeHtml(badge.text)}</span> <span>${isExpanded ? "▴" : "▾"}</span>`;
        splitBtn.addEventListener("click", () => {
          if (uiState.expandedExpenseIds.has(exp.id)) {
            uiState.expandedExpenseIds.delete(exp.id);
          } else {
            uiState.expandedExpenseIds.add(exp.id);
          }
          renderExpenses(computeSettlement(state.people, state.expenses));
        });

        footerBar.appendChild(splitBtn);

        card.appendChild(topRow);
        card.appendChild(payRow);
        card.appendChild(footerBar);

        if (isExpanded) {
          card.appendChild(buildSplitDrawer(exp, diag));
        }

        els.expensesList.appendChild(card);
        refreshExpenseDiagnosticsInPlace(exp.id, calc);
      });
    }

    function buildSplitDrawer(exp, diag) {
      const drawer = document.createElement("div");
      drawer.className = "split-drawer";

      // Mode selector: Equal vs Custom (% <-> Amount)
      const seg = document.createElement("div");
      seg.className = "segmented-control";
      [
        { id: "equal", label: "Equal" },
        { id: "custom", label: "Custom (% / Amount)" },
      ].forEach((mode) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "seg-btn" + (exp.splitMode === mode.id ? " active" : "");
        btn.textContent = mode.label;
        btn.addEventListener("click", () => {
          if (exp.splitMode === mode.id) return;
          exp.splitMode = mode.id;
          if (mode.id === "custom") {
            const hasAny = state.people.some(
              (p) =>
                exp.customSplits &&
                exp.customSplits[p.id] &&
                String(exp.customSplits[p.id].value || "").trim() !== ""
            );
            if (!hasAny) {
              seedCustomEqual(exp, true);
            }
          }
          saveState();
          renderAll();
        });
        seg.appendChild(btn);
      });
      drawer.appendChild(seg);

      if (exp.splitMode === "equal") {
        const pills = document.createElement("div");
        pills.className = "participant-pills";
        state.people.forEach((p) => {
          const active = exp.participants[p.id] !== false;
          const pill = document.createElement("button");
          pill.type = "button";
          pill.className = "participant-pill" + (active ? " active" : "");
          pill.innerHTML = `<span>${active ? "✓" : "+"}</span> <span>${escapeHtml(p.name)}</span>`;
          pill.addEventListener("click", () => {
            exp.participants[p.id] = !active;
            saveState();
            renderAll();
          });
          pills.appendChild(pill);
        });
        drawer.appendChild(pills);
      } else {
        if (!exp.customSplits) exp.customSplits = {};
        const list = document.createElement("div");
        list.className = "custom-split-list";

        state.people.forEach((p) => {
          if (!exp.customSplits[p.id]) {
            exp.customSplits[p.id] = { mode: "percent", value: "" };
          }
          const entry = exp.customSplits[p.id];
          const info = (diag.customRowInfo && diag.customRowInfo[p.id]) || {
            mode: entry.mode,
            ok: true,
            cents: 0,
            pct: null,
          };

          const row = document.createElement("div");
          row.className = "custom-split-row";

          const nameSpan = document.createElement("span");
          nameSpan.className = "custom-split-name";
          nameSpan.textContent = p.name;

          const dualGroup = document.createElement("div");
          dualGroup.className = "dual-input-group";

          // Percentage field
          const pctWrap = document.createElement("div");
          pctWrap.className = "unit-field";
          pctWrap.dataset.pctWrapFor = `${exp.id}:${p.id}`;

          const pctInput = document.createElement("input");
          pctInput.type = "text";
          pctInput.className = "unit-input unit-input-pct";
          pctInput.placeholder = "0";
          pctInput.setAttribute("inputmode", "decimal");
          pctInput.setAttribute("autocomplete", "off");
          pctInput.setAttribute("aria-label", `${p.name} percentage`);
          pctInput.dataset.pctInputFor = `${exp.id}:${p.id}`;
          pctInput.value =
            entry.mode === "percent"
              ? entry.value
              : info.ok && String(entry.value || "").trim() !== "" && info.pct != null
                ? formatPct(info.pct)
                : "";

          const pctSym = document.createElement("span");
          pctSym.className = "unit-symbol";
          pctSym.textContent = "%";

          pctWrap.appendChild(pctInput);
          pctWrap.appendChild(pctSym);

          const linkIcon = document.createElement("span");
          linkIcon.className = "dual-link-icon";
          linkIcon.setAttribute("aria-hidden", "true");
          linkIcon.textContent = "↔";

          // Amount field
          const amtWrap = document.createElement("div");
          amtWrap.className = "unit-field";
          amtWrap.dataset.amtWrapFor = `${exp.id}:${p.id}`;

          const amtSym = document.createElement("span");
          amtSym.className = "unit-symbol";
          amtSym.textContent = state.currency || "#";

          const amtInput = document.createElement("input");
          amtInput.type = "text";
          amtInput.className = "unit-input unit-input-amt";
          amtInput.placeholder = "0.00";
          amtInput.setAttribute("inputmode", "decimal");
          amtInput.setAttribute("autocomplete", "off");
          amtInput.setAttribute("aria-label", `${p.name} amount`);
          amtInput.dataset.amtInputFor = `${exp.id}:${p.id}`;
          amtInput.value =
            entry.mode === "amount"
              ? entry.value
              : info.ok && String(entry.value || "").trim() !== ""
                ? (info.cents / 100).toFixed(2)
                : "";

          amtWrap.appendChild(amtSym);
          amtWrap.appendChild(amtInput);

          pctInput.addEventListener("input", (e) => {
            exp.customSplits[p.id] = { mode: "percent", value: e.target.value };
            saveState();
            const latest = updateResultsOnly();
            refreshExpenseDiagnosticsInPlace(exp.id, latest);
          });

          amtInput.addEventListener("input", (e) => {
            exp.customSplits[p.id] = { mode: "amount", value: e.target.value };
            saveState();
            const latest = updateResultsOnly();
            refreshExpenseDiagnosticsInPlace(exp.id, latest);
          });

          dualGroup.appendChild(pctWrap);
          dualGroup.appendChild(linkIcon);
          dualGroup.appendChild(amtWrap);

          row.appendChild(nameSpan);
          row.appendChild(dualGroup);
          list.appendChild(row);
        });

        drawer.appendChild(list);
      }

      const statusBar = document.createElement("div");
      statusBar.className = "split-status-bar";
      statusBar.dataset.splitStatusFor = exp.id;
      drawer.appendChild(statusBar);

      if (exp.splitMode === "custom") {
        const actions = document.createElement("div");
        actions.className = "split-helper-actions";

        const splitRestBtn = document.createElement("button");
        splitRestBtn.type = "button";
        splitRestBtn.className = "btn btn-secondary btn-sm";
        splitRestBtn.dataset.splitRestFor = exp.id;
        splitRestBtn.textContent = "Split Rest";
        splitRestBtn.addEventListener("click", () => {
          const latestDiag = computeSettlement(state.people, state.expenses)
            .expenseDiagnostics[exp.id];
          if (!latestDiag || !latestDiag.amountOk || latestDiag.amountCents <= 0) return;
          const diff = latestDiag.customDiffCents;
          if (!diff || diff <= 0) return;

          const emptyPeople = state.people.filter((p) => {
            const val =
              exp.customSplits &&
              exp.customSplits[p.id] &&
              String(exp.customSplits[p.id].value || "").trim();
            return !val || val === "0" || val === "0.00";
          });
          if (emptyPeople.length === 0) return;

          const restAlloc = allocateByWeights(
            diff,
            emptyPeople.map((p) => ({ id: p.id, weight: 1 }))
          );
          emptyPeople.forEach((p) => {
            const c = restAlloc[p.id] || 0;
            exp.customSplits[p.id] = {
              mode: "amount",
              value: (c / 100).toFixed(2),
            };
          });
          saveState();
          renderAll();
        });

        const equalBtn = document.createElement("button");
        equalBtn.type = "button";
        equalBtn.className = "btn btn-secondary btn-sm";
        equalBtn.textContent = "Split Equally";
        equalBtn.addEventListener("click", () => {
          seedCustomEqual(exp, false);
          saveState();
          renderAll();
        });

        const clearBtn = document.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "btn btn-ghost btn-sm";
        clearBtn.textContent = "Clear";
        clearBtn.addEventListener("click", () => {
          state.people.forEach((p) => {
            exp.customSplits[p.id] = { mode: "percent", value: "" };
          });
          saveState();
          renderAll();
        });

        actions.appendChild(splitRestBtn);
        actions.appendChild(equalBtn);
        actions.appendChild(clearBtn);
        statusBar.appendChild(actions);
      }

      return drawer;
    }

    function refreshExpenseDiagnosticsInPlace(expId, calc) {
      const exp = state.expenses.find((e) => e.id === expId);
      const diag = calc.expenseDiagnostics[expId];
      if (!exp || !diag) return;

      const previewEl = els.expensesList.querySelector(`[data-preview-for="${expId}"]`);
      if (previewEl) {
        previewEl.classList.remove("error", "valid-expr");
        if (!diag.amountOk) {
          previewEl.classList.add("error");
          previewEl.textContent = diag.amountError;
        } else if (diag.isExpression && exp.amountExpr.trim() !== "") {
          previewEl.classList.add("valid-expr");
          previewEl.textContent = `= ${formatMoney(diag.amountCents, state.currency)}`;
        } else {
          previewEl.textContent = "";
        }
      }

      const card = els.expensesList.querySelector(`[data-expense-id="${expId}"]`);
      if (card) {
        card.classList.toggle("has-error", !diag.amountOk || !diag.splitOk);
      }

      const splitBtn = els.expensesList.querySelector(`[data-split-btn-for="${expId}"]`);
      if (splitBtn) {
        const badge = getSplitBadgeText(exp);
        splitBtn.classList.toggle("is-custom", badge.custom);
        const isExpanded = uiState.expandedExpenseIds.has(expId);
        splitBtn.innerHTML = `<span>Split: ${escapeHtml(badge.text)}</span> <span>${isExpanded ? "▴" : "▾"}</span>`;
      }

      // Sync linked % <-> Amount fields without overwriting the active driver input
      if (exp.splitMode === "custom" && diag.customRowInfo) {
        state.people.forEach((p) => {
          const entry = (exp.customSplits && exp.customSplits[p.id]) || {
            mode: "percent",
            value: "",
          };
          const info = diag.customRowInfo[p.id];
          const pctWrap = els.expensesList.querySelector(`[data-pct-wrap-for="${expId}:${p.id}"]`);
          const amtWrap = els.expensesList.querySelector(`[data-amt-wrap-for="${expId}:${p.id}"]`);
          const pctInput = els.expensesList.querySelector(`[data-pct-input-for="${expId}:${p.id}"]`);
          const amtInput = els.expensesList.querySelector(`[data-amt-input-for="${expId}:${p.id}"]`);
          if (!info || !pctWrap || !amtWrap || !pctInput || !amtInput) return;

          const hasVal = String(entry.value || "").trim() !== "";
          pctWrap.classList.toggle("is-driver", hasVal && entry.mode === "percent");
          amtWrap.classList.toggle("is-driver", hasVal && entry.mode === "amount");
          pctWrap.classList.toggle("has-row-error", !info.ok && entry.mode === "percent");
          amtWrap.classList.toggle("has-row-error", !info.ok && entry.mode === "amount");

          if (entry.mode === "percent") {
            amtInput.value =
              info.ok && hasVal ? (info.cents / 100).toFixed(2) : "";
          } else {
            pctInput.value =
              info.ok && hasVal && info.pct != null ? formatPct(info.pct) : "";
          }
        });
      }

      const statusBar = els.expensesList.querySelector(
        `[data-split-status-for="${expId}"]`
      );
      if (statusBar) {
        const splitRestBtn = statusBar.querySelector(`[data-split-rest-for="${expId}"]`);
        if (splitRestBtn) {
          const hasEmpty = state.people.some((p) => {
            const val =
              exp.customSplits &&
              exp.customSplits[p.id] &&
              String(exp.customSplits[p.id].value || "").trim();
            return !val || val === "0" || val === "0.00";
          });
          splitRestBtn.hidden = !(
            diag.amountOk &&
            diag.amountCents > 0 &&
            typeof diag.customDiffCents === "number" &&
            diag.customDiffCents > 0 &&
            hasEmpty
          );
        }

        let msgEl = statusBar.querySelector(".split-status-msg");
        if (!msgEl) {
          msgEl = document.createElement("span");
          msgEl.className = "split-status-msg";
          statusBar.prepend(msgEl);
        }
        msgEl.classList.remove("status-ok", "status-bad");

        if (exp.splitMode === "custom") {
          if (!diag.splitOk) {
            msgEl.classList.add("status-bad");
            if (typeof diag.customDiffCents === "number" && diag.amountCents > 0) {
              const label = diag.customDiffCents > 0 ? "Remaining" : "Over by";
              const diffPct =
                diag.amountCents > 0
                  ? formatPct((Math.abs(diag.customDiffCents) / diag.amountCents) * 100)
                  : "0";
              msgEl.textContent = `${label}: ${formatMoney(
                Math.abs(diag.customDiffCents),
                state.currency
              )} (${diffPct}%)`;
            } else {
              msgEl.textContent = diag.splitMessage;
            }
          } else if (diag.amountCents > 0) {
            msgEl.classList.add("status-ok");
            msgEl.textContent = "Split balanced (100%) ✓";
          } else {
            msgEl.textContent = "Enter expense amount above, or set %";
          }
        } else if (!diag.splitOk) {
          msgEl.classList.add("status-bad");
          msgEl.textContent = diag.splitMessage;
        } else {
          msgEl.textContent = "Tap any person to include or exclude";
        }
      }
    }

    function renderResults(calc) {
      els.statTotal.textContent = formatMoney(calc.grandTotalCents, state.currency);
      els.statPeople.textContent = String(calc.summary.length);
      els.statAvg.textContent = formatMoney(calc.avgCents, state.currency);

      // Alerts
      els.settlementAlerts.innerHTML = "";
      calc.issues.forEach((msg) => {
        const alert = document.createElement("div");
        alert.className = "alert alert-warning";
        alert.textContent = msg;
        els.settlementAlerts.appendChild(alert);
      });

      // Settlement transactions
      els.settlementList.innerHTML = "";
      if (calc.summary.length < 2) {
        els.settlementList.innerHTML =
          '<div class="empty-state"><p>Add at least 2 people to calculate transfers.</p></div>';
        els.copyPlanBtn.disabled = true;
        if (els.shareImageBtn) els.shareImageBtn.disabled = true;
      } else if (calc.transactions.length === 0) {
        els.settlementList.innerHTML =
          '<div class="settled-banner">All settled! No transactions needed.</div>';
        const disableActions = calc.grandTotalCents === 0;
        els.copyPlanBtn.disabled = disableActions;
        if (els.shareImageBtn) els.shareImageBtn.disabled = disableActions;
      } else {
        calc.transactions.forEach((tx) => {
          const row = document.createElement("div");
          row.className = "tx-card";
          row.innerHTML = `
            <div class="tx-parties">
              <span class="tx-from">${escapeHtml(tx.fromName)}</span>
              <span class="tx-arrow">pays</span>
              <span class="tx-to">${escapeHtml(tx.toName)}</span>
            </div>
            <span class="tx-amount">${escapeHtml(
              formatMoney(tx.amountCents, state.currency)
            )}</span>
          `;
          els.settlementList.appendChild(row);
        });
        els.copyPlanBtn.disabled = false;
        if (els.shareImageBtn) els.shareImageBtn.disabled = false;
      }

      // Summary table
      els.summaryTbody.innerHTML = "";
      if (calc.summary.length === 0) {
        els.summaryTbody.innerHTML =
          '<tr><td colspan="4" class="table-empty">No people added yet.</td></tr>';
        return;
      }

      calc.summary
        .slice()
        .sort((a, b) => b.netCents - a.netCents)
        .forEach((row) => {
          const tr = document.createElement("tr");
          const balClass =
            row.netCents > 0 ? "bal-pos" : row.netCents < 0 ? "bal-neg" : "bal-zero";
          const prefix = row.netCents > 0 ? "+" : "";
          tr.innerHTML = `
            <td>${escapeHtml(row.name)}</td>
            <td class="num">${escapeHtml(formatMoney(row.paidCents, state.currency))}</td>
            <td class="num">${escapeHtml(formatMoney(row.shareCents, state.currency))}</td>
            <td class="num ${balClass}">${prefix}${escapeHtml(
            formatMoney(row.netCents, state.currency)
          )}</td>
          `;
          els.summaryTbody.appendChild(tr);
        });
    }

    function getActiveCalculation() {
      return state.mode === "basic"
        ? computeBasicSettlement(state.basic)
        : computeSettlement(state.people, state.expenses);
    }

    function updateResultsOnly() {
      const calc = getActiveCalculation();
      renderResults(calc);
      return calc;
    }

    function renderModeChrome() {
      const isBasic = state.mode === "basic";
      if (els.modeBasicBtn) {
        els.modeBasicBtn.classList.toggle("active", isBasic);
        els.modeBasicBtn.setAttribute("aria-selected", String(isBasic));
      }
      if (els.modeAdvancedBtn) {
        els.modeAdvancedBtn.classList.toggle("active", !isBasic);
        els.modeAdvancedBtn.setAttribute("aria-selected", String(!isBasic));
      }
      if (els.modeCaption) {
        els.modeCaption.textContent = isBasic
          ? "One total per person – best for quick equal or custom splits."
          : "Separate bills – exclude people from specific expenses.";
      }
      if (els.basicPanel) els.basicPanel.hidden = !isBasic;
      if (els.advancedPanel) els.advancedPanel.hidden = isBasic;
      if (els.sampleBanner) {
        els.sampleBanner.hidden = !currentModeIsSample();
      }
    }

    function renderAll() {
      els.currencySelect.value = state.currency;
      renderModeChrome();
      const calc = getActiveCalculation();
      if (state.mode === "basic") {
        renderBasicMode(calc);
      } else {
        renderPeople();
        renderExpenses(calc);
      }
      renderResults(calc);
    }

    // Event wiring
    if (els.modeBasicBtn) {
      els.modeBasicBtn.addEventListener("click", () => {
        if (state.mode === "basic") return;
        state.mode = "basic";
        saveState();
        renderAll();
      });
    }

    if (els.modeAdvancedBtn) {
      els.modeAdvancedBtn.addEventListener("click", () => {
        if (state.mode === "advanced") return;
        state.mode = "advanced";
        saveState();
        renderAll();
      });
    }

    if (els.basicAddRowBtn) {
      els.basicAddRowBtn.addEventListener("click", () => {
        state.basic.rows.push({ id: uid("b"), name: "", amountExpr: "" });
        saveState();
        renderAll();
        const rows = els.basicRowsList.querySelectorAll(".basic-row");
        const lastRow = rows[rows.length - 1];
        if (lastRow) {
          lastRow.scrollIntoView({ behavior: "smooth", block: "nearest" });
          const firstInput = lastRow.querySelector('input[type="text"]');
          if (firstInput) firstInput.focus();
        }
      });
    }

    if (els.basicTrySampleBtn) {
      els.basicTrySampleBtn.addEventListener("click", loadBasicSampleData);
    }

    if (els.basicSplitEqualBtn) {
      els.basicSplitEqualBtn.addEventListener("click", () => {
        if (state.basic.splitMode === "equal") return;
        state.basic.splitMode = "equal";
        saveState();
        renderAll();
      });
    }

    if (els.basicSplitCustomBtn) {
      els.basicSplitCustomBtn.addEventListener("click", () => {
        if (state.basic.splitMode === "custom") return;
        state.basic.splitMode = "custom";
        const hasAny = state.basic.rows.some((r) => {
          const entry = state.basic.customSplits[r.id];
          return entry && String(entry.value || "").trim() !== "";
        });
        if (!hasAny) {
          seedBasicCustomEqual();
        }
        saveState();
        renderAll();
      });
    }

    if (els.themeToggle) {
      els.themeToggle.addEventListener("click", () => {
        const next = getEffectiveTheme() === "dark" ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", next);
        try {
          localStorage.setItem(THEME_KEY, next);
        } catch (_) {}
        updateThemeButton();
      });
    }

    if (window.matchMedia) {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      if (typeof mq.addEventListener === "function") {
        mq.addEventListener("change", () => {
          if (!document.documentElement.getAttribute("data-theme")) {
            updateThemeButton();
          }
        });
      }
    }

    if (els.startFreshBtn) {
      els.startFreshBtn.addEventListener("click", () => {
        clearCurrentModeData();
      });
    }

    els.currencySelect.addEventListener("change", (e) => {
      state.currency = e.target.value;
      saveState();
      renderAll();
    });

    els.addPersonForm.addEventListener("submit", (e) => {
      e.preventDefault();
      addPeopleFromInput(els.personNameInput.value);
      els.personNameInput.value = "";
      els.personNameInput.focus();
    });

    els.addExpenseBtn.addEventListener("click", () => {
      if (state.people.length === 0) return;
      state.expenses.push(createExpense());
      saveState();
      renderAll();
      const cards = els.expensesList.querySelectorAll(".expense-card");
      const lastCard = cards[cards.length - 1];
      if (lastCard) {
        lastCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
        const noteInput = lastCard.querySelector(".expense-note");
        if (noteInput) noteInput.focus();
      }
    });

    els.resetBtn.addEventListener("click", () => {
      if (currentModeHasData() && !currentModeIsSample()) {
        const confirmed = window.confirm(
          state.mode === "basic"
            ? "Clear all rows in Basic mode? This cannot be undone."
            : "Clear all people and expenses in Advanced mode? This cannot be undone."
        );
        if (!confirmed) return;
      }
      clearCurrentModeData();
    });

    function drawRoundedRect(ctx, x, y, w, h, r) {
      const radius = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.arcTo(x + w, y, x + w, y + h, radius);
      ctx.arcTo(x + w, y + h, x, y + h, radius);
      ctx.arcTo(x, y + h, x, y, radius);
      ctx.arcTo(x, y, x + w, y, radius);
      ctx.closePath();
    }

    function drawContriCalcLogo(ctx, x, y, size) {
      ctx.save();
      const grad = ctx.createLinearGradient(x, y, x + size, y + size);
      grad.addColorStop(0, "#2563eb");
      grad.addColorStop(1, "#1d4ed8");
      drawRoundedRect(ctx, x, y, size, size, size * 0.24);
      ctx.fillStyle = grad;
      ctx.fill();

      // White split-circle coin / division emblem
      const cx = x + size / 2;
      const cy = y + size / 2;
      const r = size * 0.3;

      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();

      // Diagonal cut in matching blue
      ctx.strokeStyle = "#1f56e1";
      ctx.lineWidth = Math.max(2, size * 0.08);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.85, cy + r * 0.85);
      ctx.lineTo(cx + r * 0.85, cy - r * 0.85);
      ctx.stroke();

      // Two blue dots
      ctx.fillStyle = "#1f56e1";
      const dotR = Math.max(1.4, size * 0.068);
      ctx.beginPath();
      ctx.arc(cx - r * 0.36, cy - r * 0.36, dotR, 0, Math.PI * 2);
      ctx.arc(cx + r * 0.36, cy + r * 0.36, dotR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    function truncateCanvasText(ctx, text, maxWidth) {
      const str = String(text || "");
      if (ctx.measureText(str).width <= maxWidth) return str;
      const ell = "…";
      let out = str;
      while (out.length > 0 && ctx.measureText(out + ell).width > maxWidth) {
        out = out.slice(0, -1);
      }
      return out ? out + ell : str;
    }

    function generateSettlementImageBlob(calc, theme, currencySymbol) {
      const isDark = theme === "dark";
      const pal = isDark
        ? {
            bg: "#0b1120",
            card: "#111827",
            muted: "#1e293b",
            border: "#263244",
            text: "#f1f5f9",
            textMuted: "#94a3b8",
            primary: "#3b82f6",
            success: "#4ade80",
            successSoft: "rgba(34, 197, 94, 0.16)",
            danger: "#f87171",
          }
        : {
            bg: "#f4f6fb",
            card: "#ffffff",
            muted: "#f8fafc",
            border: "#e2e8f0",
            text: "#0f172a",
            textMuted: "#64748b",
            primary: "#2563eb",
            success: "#15803d",
            successSoft: "#f0fdf4",
            danger: "#b91c1c",
          };

      const font =
        'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
      const W = 640;
      const outerPad = 24;
      const cardX = outerPad;
      const cardW = W - outerPad * 2;
      const innerPad = 28;
      const contentX = cardX + innerPad;
      const contentW = cardW - innerPad * 2;

      const sortedSummary = calc.summary
        .slice()
        .sort((a, b) => b.netCents - a.netCents);
      const txCount = Math.max(1, calc.transactions.length);
      const txRowH = 44;
      const txGap = 8;
      const txSectionH =
        calc.transactions.length === 0
          ? 48
          : txCount * txRowH + (txCount - 1) * txGap;
      const tableRowH = 38;
      const tableH = 32 + sortedSummary.length * tableRowH;

      const H =
        outerPad + // top outer
        innerPad + // top card pad
        46 + // header
        20 + // gap
        68 + // stats strip
        26 + // gap
        24 + // "WHO PAYS WHOM" title
        txSectionH +
        26 + // gap
        24 + // "SUMMARY BREAKDOWN" title
        tableH +
        22 + // gap before footer
        44 + // footer
        18 + // bottom card pad
        outerPad; // bottom outer

      const dpr = 2;
      const canvas = document.createElement("canvas");
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      const ctx = canvas.getContext("2d");
      ctx.scale(dpr, dpr);

      // Outer background
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, W, H);

      // Main card
      drawRoundedRect(ctx, cardX, outerPad, cardW, H - outerPad * 2, 18);
      ctx.fillStyle = pal.card;
      ctx.fill();
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      ctx.stroke();

      let y = outerPad + innerPad;

      // Header: logo + brand + date
      drawContriCalcLogo(ctx, contentX, y, 40);
      ctx.fillStyle = pal.text;
      ctx.font = `700 20px ${font}`;
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      ctx.fillText("ContriCalc", contentX + 52, y + 1);

      ctx.fillStyle = pal.textMuted;
      ctx.font = `500 12.5px ${font}`;
      ctx.fillText("Settlement Summary", contentX + 52, y + 25);

      const dateStr = new Date().toLocaleDateString(undefined, {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
      ctx.fillStyle = pal.textMuted;
      ctx.font = `500 12px ${font}`;
      ctx.textAlign = "right";
      ctx.fillText(dateStr, contentX + contentW, y + 13);

      y += 46 + 20;

      // Stats strip (3 equal boxes)
      const statGap = 10;
      const statW = (contentW - statGap * 2) / 3;
      const statH = 68;
      const stats = [
        { label: "TOTAL SPENT", value: formatMoney(calc.grandTotalCents, currencySymbol) },
        { label: "PEOPLE", value: String(calc.summary.length) },
        { label: "AVG / PERSON", value: formatMoney(calc.avgCents, currencySymbol) },
      ];
      stats.forEach((st, idx) => {
        const sx = contentX + idx * (statW + statGap);
        drawRoundedRect(ctx, sx, y, statW, statH, 12);
        ctx.fillStyle = pal.muted;
        ctx.fill();
        ctx.strokeStyle = pal.border;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.textAlign = "left";
        ctx.fillStyle = pal.textMuted;
        ctx.font = `600 10.5px ${font}`;
        ctx.fillText(st.label, sx + 12, y + 14);

        ctx.fillStyle = pal.text;
        ctx.font = `700 16px ${font}`;
        ctx.fillText(truncateCanvasText(ctx, st.value, statW - 24), sx + 12, y + 34);
      });

      y += statH + 26;

      // Section: WHO PAYS WHOM
      ctx.textAlign = "left";
      ctx.fillStyle = pal.textMuted;
      ctx.font = `700 11.5px ${font}`;
      ctx.fillText("WHO PAYS WHOM", contentX, y);
      y += 24;

      if (calc.transactions.length === 0) {
        drawRoundedRect(ctx, contentX, y, contentW, 48, 12);
        ctx.fillStyle = pal.successSoft;
        ctx.fill();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = pal.success;
        ctx.font = `700 14px ${font}`;
        ctx.fillText("All settled! No transactions needed.", contentX + contentW / 2, y + 24);
        ctx.textBaseline = "top";
        y += 48;
      } else {
        calc.transactions.forEach((tx, idx) => {
          drawRoundedRect(ctx, contentX, y, contentW, txRowH, 11);
          ctx.fillStyle = pal.muted;
          ctx.fill();
          ctx.strokeStyle = pal.border;
          ctx.lineWidth = 1;
          ctx.stroke();

          const midY = y + txRowH / 2;
          ctx.textBaseline = "middle";

          const amtText = formatMoney(tx.amountCents, currencySymbol);
          ctx.font = `700 13.5px ${font}`;
          const pillW = Math.max(76, ctx.measureText(amtText).width + 22);
          const pillX = contentX + contentW - 12 - pillW;
          const pillH = 28;
          drawRoundedRect(ctx, pillX, midY - pillH / 2, pillW, pillH, 14);
          ctx.fillStyle = pal.successSoft;
          ctx.fill();

          ctx.textAlign = "center";
          ctx.fillStyle = pal.success;
          ctx.fillText(amtText, pillX + pillW / 2, midY + 0.5);

          // Left side: From pays To
          const maxTextW = pillX - (contentX + 14) - 12;
          ctx.textAlign = "left";
          ctx.font = `700 13.5px ${font}`;
          const paysW = ctx.measureText(" pays ").width;
          const eachMax = Math.max(40, (maxTextW - paysW) / 2);
          const fromTxt = truncateCanvasText(ctx, tx.fromName, eachMax);
          const toTxt = truncateCanvasText(ctx, tx.toName, eachMax);

          let txX = contentX + 14;
          ctx.fillStyle = pal.text;
          ctx.fillText(fromTxt, txX, midY + 0.5);
          txX += ctx.measureText(fromTxt).width;

          ctx.fillStyle = pal.textMuted;
          ctx.font = `500 13px ${font}`;
          ctx.fillText(" pays ", txX, midY + 0.5);
          txX += ctx.measureText(" pays ").width;

          ctx.fillStyle = pal.primary;
          ctx.font = `700 13.5px ${font}`;
          ctx.fillText(toTxt, txX, midY + 0.5);

          ctx.textBaseline = "top";
          y += txRowH + (idx < calc.transactions.length - 1 ? txGap : 0);
        });
      }

      y += 26;

      // Section: SUMMARY BREAKDOWN
      ctx.textAlign = "left";
      ctx.fillStyle = pal.textMuted;
      ctx.font = `700 11.5px ${font}`;
      ctx.fillText("SUMMARY BREAKDOWN", contentX, y);
      y += 24;

      const colNameX = contentX + 4;
      const colPaidX = contentX + contentW * 0.54;
      const colShareX = contentX + contentW * 0.77;
      const colNetX = contentX + contentW - 4;

      ctx.font = `700 10.5px ${font}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = "left";
      ctx.fillText("PERSON", colNameX, y + 6);
      ctx.textAlign = "right";
      ctx.fillText("PAID", colPaidX, y + 6);
      ctx.fillText("SHARE", colShareX, y + 6);
      ctx.fillText("NET BALANCE", colNetX, y + 6);

      y += 26;
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(contentX, y);
      ctx.lineTo(contentX + contentW, y);
      ctx.stroke();
      y += 6;

      sortedSummary.forEach((row, idx) => {
        const midY = y + tableRowH / 2 - 2;
        ctx.textBaseline = "middle";

        ctx.textAlign = "left";
        ctx.fillStyle = pal.text;
        ctx.font = `600 13px ${font}`;
        ctx.fillText(
          truncateCanvasText(ctx, row.name, contentW * 0.34),
          colNameX,
          midY
        );

        ctx.textAlign = "right";
        ctx.font = `500 13px ${font}`;
        ctx.fillStyle = pal.text;
        ctx.fillText(formatMoney(row.paidCents, currencySymbol), colPaidX, midY);
        ctx.fillText(formatMoney(row.shareCents, currencySymbol), colShareX, midY);

        const prefix = row.netCents > 0 ? "+" : "";
        ctx.font = `700 13px ${font}`;
        ctx.fillStyle =
          row.netCents > 0 ? pal.success : row.netCents < 0 ? pal.danger : pal.textMuted;
        ctx.fillText(
          prefix + formatMoney(row.netCents, currencySymbol),
          colNetX,
          midY
        );

        ctx.textBaseline = "top";
        y += tableRowH;

        if (idx < sortedSummary.length - 1) {
          ctx.strokeStyle = pal.border;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(contentX, y - 4);
          ctx.lineTo(contentX + contentW, y - 4);
          ctx.stroke();
        }
      });

      y += 22;

      // Footer divider & branding
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(contentX, y);
      ctx.lineTo(contentX + contentW, y);
      ctx.stroke();

      const footMidY = y + 26;
      drawContriCalcLogo(ctx, contentX, footMidY - 11, 22);

      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillStyle = pal.textMuted;
      ctx.font = `500 12px ${font}`;
      const prefixTxt = "Calculated with ";
      ctx.fillText(prefixTxt, contentX + 30, footMidY);
      const pw = ctx.measureText(prefixTxt).width;
      ctx.fillStyle = pal.text;
      ctx.font = `700 12px ${font}`;
      ctx.fillText("ContriCalc", contentX + 30 + pw, footMidY);

      ctx.textAlign = "right";
      ctx.fillStyle = pal.textMuted;
      ctx.font = `500 11.5px ${font}`;
      ctx.fillText("0xmukta.github.io/Group-Expense-Splitter", contentX + contentW, footMidY);

      return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error("Could not generate PNG image"));
        }, "image/png");
      });
    }

    function flashLabel(labelEl, tempText) {
      if (!labelEl) return;
      if (!labelEl.dataset.origText) {
        labelEl.dataset.origText = labelEl.textContent;
      }
      labelEl.textContent = tempText;
      if (labelEl._flashTimer) clearTimeout(labelEl._flashTimer);
      labelEl._flashTimer = setTimeout(() => {
        labelEl.textContent = labelEl.dataset.origText;
      }, 1500);
    }

    els.copyPlanBtn.addEventListener("click", async () => {
      const calc = getActiveCalculation();
      const lines = [
        `ContriCalc Settlement (${formatMoney(calc.grandTotalCents, state.currency)} total):`,
      ];
      if (calc.transactions.length === 0) {
        lines.push("All settled! No payments needed.");
      } else {
        calc.transactions.forEach((tx) => {
          lines.push(
            `- ${tx.fromName} pays ${formatMoney(tx.amountCents, state.currency)} to ${tx.toName}`
          );
        });
      }
      const text = lines.join("\n");
      try {
        await navigator.clipboard.writeText(text);
        flashLabel(els.copyPlanLabel, "Copied!");
      } catch (_) {
        window.prompt("Copy settlement plan:", text);
      }
    });

    if (els.shareImageBtn) {
      els.shareImageBtn.addEventListener("click", async () => {
        const calc = getActiveCalculation();
        if (calc.summary.length < 2) return;
        const theme = getEffectiveTheme();
        try {
          const blob = await generateSettlementImageBlob(
            calc,
            theme,
            state.currency
          );
          const fileName = "contricalc-settlement.png";
          const file =
            typeof File === "function"
              ? new File([blob], fileName, { type: "image/png" })
              : null;

          if (
            file &&
            navigator.share &&
            navigator.canShare &&
            navigator.canShare({ files: [file] })
          ) {
            await navigator.share({
              files: [file],
              title: "ContriCalc Settlement",
            });
            flashLabel(els.shareImageLabel, "Shared!");
            return;
          }

          // Fallback: download PNG
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          flashLabel(els.shareImageLabel, "Saved!");
        } catch (err) {
          if (err && err.name === "AbortError") return;
          window.alert("Could not create the settlement image in this browser.");
        }
      });
    }

    // Init: start clean in Basic mode by default
    updateThemeButton();
    loadState();
    renderAll();
  }

  return {
    evaluateExpression,
    allocateByWeights,
    computeBasicSettlement,
    computeSettlement,
    formatMoney,
    toCents,
  };
});
