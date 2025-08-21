/* ============================================================
 * Server Room Dashboard - config.js (Ultimate Flagship • Full)
 * 已對齊你的檔名：
 *   - 出水溫度：outlet_temp.csv
 *   - 負載率：load_percent.csv
 * 其餘保持一致。CSV 放在 /data 資料夾下。
 * ------------------------------------------------------------
 * CSV 需求：
 *   - 表頭至少含 time（ISO 或 "yyyy-MM-dd HH:mm:ss" / "yyyy/MM/dd HH:mm:ss"）
 *   - 其餘欄位為數值欄（常用 value）
 *   例：
 *     time,value
 *     2025-08-15T08:00:00,9.6
 * ============================================================ */

window.LIMIT_TARGET_ID = "out_temp";

/* 每個指標定義 */
window.DATASETS = [
  {
    id: "out_temp",
    name: "出水溫度",
    unit: "°C",
    file: "outlet_temp.csv",        // ← 依你的實際檔名
    normal: { min: 7.0, max: 12.0 },
    fieldHints: ["value", "temp_out", "col3"]
  },
  {
    id: "btu_flow",
    name: "BTU 流量",
    unit: "m³/h",
    file: "btu_flow.csv",
    normal: { min: 0, max: 120 },
    fieldHints: ["value", "flow", "ch1"]
  },
  {
    id: "btu_temp",
    name: "BTU 溫度",
    unit: "°C",
    file: "btu_temp.csv",
    normal: { min: 5, max: 18 },
    fieldHints: ["value", "temp", "col2"]
  },
  {
    id: "kw_power",
    name: "電表功率",
    unit: "kW",
    file: "kw_power.csv",
    normal: { min: 0, max: 80 },
    fieldHints: ["value", "power_kw"]
  },
  {
    id: "btu_heat",
    name: "BTU 熱量",
    unit: "kBTU",
    file: "btu_heat.csv",
    normal: { min: 0, max: 500 },
    fieldHints: ["value", "heat"]
  },
  {
    id: "a_current",
    name: "負載電流",
    unit: "A",
    file: "a_current.csv",
    normal: { min: 0, max: 300 },
    fieldHints: ["value", "current_a"]
  },
  {
    id: "load_pct",
    name: "負載率",
    unit: "%",
    file: "load_percent.csv",       // ← 依你的實際檔名
    normal: { min: 0, max: 100 },
    fieldHints: ["value", "pct"]
  }
];

/* -------------------- 進階可選設定 -------------------- */

/* 欄位白名單（若你的 CSV 欄位很多、只想讓選單顯示部分欄位） */
window.FIELD_WHITELIST = {
  // out_temp: ["value", "temp_out"],
  // kw_power: ["value", "power_kw"]
};

/* 若你的資料不在 /data，取消註解並改路徑（結尾會自動補 /） */
// window.DATA_DIR = "./data/";

/* 單位覆寫（可讓某些圖用不同顯示單位） */
// window.UNIT_OVERRIDE = {
//   a_current: "kA"
// };

/* 預設時間窗 / 自動刷新（也能透過 UI 或 localStorage 設定） */
// localStorage.setItem("tw","24h");    // 1h / 6h / 24h / 7d / all
// localStorage.setItem("ar",30000);    // 0 / 10000 / 30000 / 60000

/* 聚合 / 異常檢測預設 */
// localStorage.setItem("agg","none");  // none / ma5 / ma15
// localStorage.setItem("outlier","off"); // off / on

/* ============================================================
 * 備註：
 * - 新增指標：在 index.html 複製一張 panel、改 data-panel/id，
 *   並在這裡 DATASETS push 一筆設定與對應 CSV 檔，即可自動套用。
 * ============================================================ */
