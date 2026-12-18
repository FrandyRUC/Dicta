"use strict";

async function loadPracticeBank() {
  const topic = document.getElementById("practice-topic").value;
  const practiceType = document.getElementById("practice-type").value;
  const params = new URLSearchParams();
  if (topic) params.set("topic", topic);
  if (practiceType) params.set("practice_type", practiceType);
  const query = params.toString();
  const data = await api("/api/practice-bank" + (query ? "?" + query : ""));
  const root = document.getElementById("practice-bank-list");
  const blocks = [];

  for (const group of data.quick_groups) {
    const state = group.state || {};
    const status = state.learned ? "已掌握" : group.part === "retest" ? "待复测" : state.stage ? "练习中" : "新题";
    blocks.push(`
      <article class="bank-item">
        <div class="bank-item-meta"><span>${escapeHtml(group.topic)}</span><span>Part 1 · ${escapeHtml(status)}</span></div>
        <h2>${escapeHtml(group.title)}</h2>
        <p>${group.questions.length} 个快问快答问题</p>
        <ul>${group.questions.map((q) => `<li>${escapeHtml(q.text)}</li>`).join("")}</ul>
        <button class="btn start bank-start" data-kind="quick" data-id="${escapeHtml(group.id)}">开始这一组</button>
      </article>`);
  }

  for (const q of data.full_questions) {
    const status = q.learned ? "已掌握" : q.part === "retest" ? "待复测" : q.stage ? "练习中" : "新题";
    blocks.push(`
      <article class="bank-item">
        <div class="bank-item-meta"><span>${escapeHtml(q.topic)}</span><span>Part 2 · ${escapeHtml(status)}</span></div>
        <h2>${escapeHtml(q.kind === "behavioural" ? "Behavioural" : q.kind === "card" ? "Project / Design Walkthrough" : "Full Answer")}</h2>
        <p class="bank-question">${escapeHtml(q.text)}</p>
        <button class="btn start bank-start" data-kind="answer" data-id="${escapeHtml(q.id)}">开始回答</button>
      </article>`);
  }

  root.innerHTML = blocks.length ? blocks.join("") : '<p class="hint">这个组合暂时没有可练习的题目。可以换一个主题或练习类型。</p>';
}

async function startBankItem(button) {
  button.disabled = true;
  try {
    const topic = document.getElementById("practice-topic").value;
    const practiceType = document.getElementById("practice-type").value;
    const params = new URLSearchParams();
    if (topic) params.set("topic", topic);
    if (practiceType) params.set("practice_type", practiceType);
    const query = params.toString();
    const data = await api("/api/practice-bank" + (query ? "?" + query : ""));
    if (button.dataset.kind === "quick") {
      const group = data.quick_groups.find((g) => g.id === button.dataset.id);
      if (!group) throw new Error("这组题目已不可用，请刷新题库");
      const result = await runQuickGroup({ ...group, options: [group] });
      showDailySummary({ mode: "quick", quick: result || [], answers: [] });
    } else {
      const q = data.full_questions.find((item) => item.id === button.dataset.id);
      if (!q) throw new Error("这道题已不可用，请刷新题库");
      const result = await runAnswers([q]);
      showDailySummary({ mode: "answer", quick: [], answers: result || [] });
    }
  } catch (error) {
    toast(error.message || "无法开始练习");
    button.disabled = false;
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const topic = document.getElementById("practice-topic");
  const type = document.getElementById("practice-type");
  if (!topic || !type) return;
  topic.addEventListener("change", () => loadPracticeBank().catch((e) => toast(e.message)));
  type.addEventListener("change", () => loadPracticeBank().catch((e) => toast(e.message)));
  document.getElementById("practice-bank-list").addEventListener("click", (event) => {
    const button = event.target.closest(".bank-start");
    if (button && !button.disabled) startBankItem(button);
  });
});
