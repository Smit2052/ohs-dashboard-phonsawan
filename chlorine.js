(function () {
  'use strict';

  const PIPE_ZONES = Object.freeze({
    source: { key: 'source', label: 'ต้นท่อ', shortLabel: 'ต้นท่อ', printLabel: 'ต้นท่อ (ถังพักน้ำหลัก/จุดจ่ายน้ำหลัก)', min: 0.5, max: 1.0, rangeText: '0.5 – 1.0 mg/L', left: 33.33, width: 33.33, hintClass: 'text-teal-800 bg-teal-50 border-teal-200', badgeClass: 'bg-teal-100 text-teal-800' },
    mid: { key: 'mid', label: 'กลางท่อ', shortLabel: 'กลางท่อ', printLabel: 'กลางท่อ (ระหว่างต้นท่อ-ปลายท่อ)', min: 0.2, max: 0.5, rangeText: '0.2 – 0.5 mg/L', left: 13.33, width: 20.0, hintClass: 'text-cyan-800 bg-cyan-50 border-cyan-200', badgeClass: 'bg-cyan-100 text-cyan-800' },
    end: { key: 'end', label: 'ปลายท่อ', shortLabel: 'ปลายท่อ', printLabel: 'ปลายท่อ (จุดใช้น้ำปลายท่อ)', min: 0.2, max: 0.5, rangeText: '0.2 – 0.5 mg/L', left: 13.33, width: 20.0, hintClass: 'text-sky-800 bg-sky-50 border-sky-200', badgeClass: 'bg-sky-100 text-sky-800' }
  });

  const THAI_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
  const STORAGE_INSPECTOR_KEY = 'ohs_chlorine_last_inspector';

  let apiBridge = null; // Set once by app.js
  let allRecords = [];
  let selectedZone = 'mid';
  let editingId = null;
  let currentPhotoDataUrl = '';
  let initialized = false;

  function escapeHTML(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function sanitizeForSheet(val) {
    if (val === null || val === undefined) return '';
    const s = String(val).trim();
    return /^[\t\r\n]*[=+\-@]/.test(s) ? "'" + s : s;
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function formatDateISO(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function formatTimeHHMM(d) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function formatDisplayTime(raw) {
    if (!raw) return '-';
    const s = String(raw).replace(/^'/, '').trim();
    const hm = s.match(/^(\d{1,2}):(\d{2})/);
    if (hm) return `${pad2(hm[1])}:${hm[2]}`;
    const d = new Date(s);
    if (!isNaN(d.getTime())) {
      // Handle Google Sheets 1899 epoch LMT (+06:42 vs +07:00) offset cleanly
      const hh = d.getHours();
      const mm = d.getMinutes();
      return `${pad2(hh)}:${pad2(mm)}`;
    }
    return s.slice(0, 10);
  }

  function updateThaiDatePreview(isoStr) {
    const el = document.getElementById('thai-date-preview');
    if (!el) return;
    if (!isoStr || !/^\d{4}-\d{2}-\d{2}$/.test(isoStr)) { el.textContent = ''; return; }
    const [y, m, d] = isoStr.split('-').map(Number);
    el.textContent = `วันที่ ${d} ${THAI_MONTHS[m - 1]} พ.ศ. ${y + 543}`;
  }

  function detectPipeZoneFromText(text) {
    const lower = String(text || '').toLowerCase();
    if (!lower.trim()) return null;
    if (lower.includes('ถังพักน้ำ') || lower.includes('ต้นท่อ') || lower.includes('โรงสูบ') || lower.includes('จุดจ่ายน้ำหลัก')) return 'source';
    if (lower.includes('กลางท่อ') || lower.includes('opd') || lower.includes('er') || lower.includes('pcu') || lower.includes('โรงครัว') || lower.includes('โภชนาการ') || lower.includes('cssd') || lower.includes('จ่ายกลาง')) return 'mid';
    if (lower.includes('ปลายท่อ') || lower.includes('ipd') || lower.includes('ผู้ป่วยใน') || lower.includes('บ้านพัก') || lower.includes('4 ชั้น')) return 'end';
    return null;
  }

  function evaluateChlorine(value, zoneKey) {
    const num = parseFloat(value);
    if (isNaN(num)) return { valid: false, status: 'empty', passed: false, label: 'รอระบุค่าคลอรีน', title: '', detail: '' };
    const z = PIPE_ZONES[zoneKey] || PIPE_ZONES.mid;
    const rounded = Math.round(num * 1000) / 1000;
    if (rounded >= z.min && rounded <= z.max) {
      return { valid: true, passed: true, status: 'pass', label: 'ผ่านเกณฑ์มาตรฐาน', title: '', detail: `อยู่ในช่วง ${z.rangeText}` };
    }
    if (rounded < z.min) {
      let guidance = 'ปลายท่อต่ำกว่า 0.2 mg/L แนะนำเปิดไล่น้ำทิ้ง 1–2 นาทีแล้วตรวจซ้ำ หากไม่ผ่านให้แจ้งซ่อมบำรุง';
      if (z.key === 'source') guidance = 'ต้นท่อต่ำกว่า 0.5 mg/L แนะนำตรวจปั๊มจ่ายคลอรีน ระดับน้ำยา และเติมคลอรีนเพิ่มแล้วตรวจซ้ำใน 1 ชม.';
      else if (z.key === 'mid') guidance = 'กลางท่อต่ำกว่า 0.2 mg/L แนะนำตรวจอัตราจ่ายคลอรีนที่ต้นท่อและเปิดไล่น้ำในท่อ แล้วตรวจซ้ำใน 1–2 ชม.';
      return { valid: true, passed: false, status: 'fail_low', label: `ไม่ผ่านเกณฑ์ (ต่ำกว่า ${z.min.toFixed(1)} mg/L)`, title: `ค่าคลอรีน "${z.label}" ต่ำกว่าเกณฑ์ (${z.rangeText})`, detail: guidance };
    }
    return { valid: true, passed: false, status: 'fail_high', label: `ไม่ผ่านเกณฑ์ (สูงกว่า ${z.max.toFixed(1)} mg/L)`, title: `ค่าคลอรีน "${z.label}" สูงกว่าเกณฑ์ (${z.rangeText})`, detail: 'ค่าคลอรีนสูงเกินมาตรฐาน อาจมีกลิ่นฉุน แนะนำปรับลดอัตราการจ่ายคลอรีนและตรวจซ้ำใน 1–2 ชม.' };
  }

  function selectPipeZone(zoneKey, isAuto) {
    if (!PIPE_ZONES[zoneKey]) zoneKey = 'mid';
    selectedZone = zoneKey;
    const radio = document.querySelector(`input[name="pipe-zone"][value="${zoneKey}"]`);
    if (radio) radio.checked = true;
    const autoNote = document.getElementById('auto-zone-note');
    if (autoNote) autoNote.classList.toggle('hidden', !isAuto);

    const activeStyles = {
      source: 'pipe-zone-card relative flex flex-col justify-between p-3.5 rounded-xl border-2 border-teal-500 bg-teal-50/80 shadow-sm cursor-pointer transition-all',
      mid: 'pipe-zone-card relative flex flex-col justify-between p-3.5 rounded-xl border-2 border-cyan-500 bg-cyan-50/80 shadow-sm cursor-pointer transition-all',
      end: 'pipe-zone-card relative flex flex-col justify-between p-3.5 rounded-xl border-2 border-sky-500 bg-sky-50/80 shadow-sm cursor-pointer transition-all'
    };
    const dotStyles = {
      source: 'zone-check-dot w-4 h-4 rounded-full border-2 border-teal-600 bg-teal-600 shrink-0 mt-0.5 flex items-center justify-center',
      mid: 'zone-check-dot w-4 h-4 rounded-full border-2 border-cyan-600 bg-cyan-600 shrink-0 mt-0.5 flex items-center justify-center',
      end: 'zone-check-dot w-4 h-4 rounded-full border-2 border-sky-600 bg-sky-600 shrink-0 mt-0.5 flex items-center justify-center'
    };

    ['source', 'mid', 'end'].forEach((k) => {
      const card = document.getElementById(`zone-card-${k}`);
      if (!card) return;
      const dot = card.querySelector('.zone-check-dot');
      if (k === zoneKey) {
        card.className = activeStyles[k];
        if (dot) dot.className = dotStyles[k];
      } else {
        card.className = 'pipe-zone-card relative flex flex-col justify-between p-3.5 rounded-xl border-2 border-slate-200 bg-white hover:border-slate-300 cursor-pointer transition-all';
        if (dot) dot.className = 'zone-check-dot w-4 h-4 rounded-full border-2 border-slate-300 bg-white shrink-0 mt-0.5 flex items-center justify-center';
      }
    });

    const z = PIPE_ZONES[zoneKey];
    const hint = document.getElementById('active-standard-hint');
    if (hint) {
      hint.textContent = `เกณฑ์${z.shortLabel}: ${z.rangeText}`;
      hint.className = `text-xs font-bold px-2.5 py-0.5 rounded-full border ${z.hintClass}`;
    }
    const band = document.getElementById('scale-pass-band');
    if (band) { band.style.left = `${z.left}%`; band.style.width = `${z.width}%`; }
    const lbl = document.getElementById('scale-pass-zone-label');
    if (lbl) lbl.textContent = `ช่วงผ่านเกณฑ์ (${z.label}): ${z.rangeText}`;

    evaluateCurrentInput();
  }

  function updateScaleAndSwatches(val) {
    const num = parseFloat(val);
    document.querySelectorAll('.color-swatch-btn').forEach((btn) => {
      const bVal = parseFloat(btn.dataset.val);
      const match = !isNaN(num) && Math.abs(num - bVal) < 0.005;
      btn.classList.toggle('border-teal-600', match);
      btn.classList.toggle('bg-teal-50', match);
      btn.classList.toggle('ring-2', match);
      btn.classList.toggle('ring-teal-200', match);
    });
    const marker = document.getElementById('scale-marker');
    const pill = document.getElementById('scale-marker-pill');
    if (!marker || !pill) return;
    if (isNaN(num) || num < 0) { marker.classList.add('hidden'); return; }
    marker.style.left = `${Math.max(0, Math.min(100, (num / 1.5) * 100))}%`;
    pill.textContent = num.toFixed(2);
    marker.classList.remove('hidden');
  }

  function evaluateCurrentInput() {
    const valInput = document.getElementById('chlorine-value');
    const res = evaluateChlorine(valInput ? valInput.value : '', selectedZone);
    const box = document.getElementById('eval-badge-box');
    const icon = document.getElementById('eval-icon');
    const text = document.getElementById('eval-text');
    const alertBox = document.getElementById('fail-guidance-alert');
    const alertTitle = document.getElementById('fail-guidance-title');
    const alertDetail = document.getElementById('fail-guidance-detail');

    if (!box || !icon || !text) return;
    if (!res.valid) {
      box.className = 'rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 flex items-center gap-3';
      icon.className = 'w-9 h-9 rounded-full bg-slate-200 text-slate-500 flex items-center justify-center shrink-0 font-bold';
      icon.textContent = '?';
      text.className = 'text-sm font-bold text-slate-600';
      text.textContent = 'รอระบุค่าคลอรีน';
      if (alertBox) alertBox.classList.add('hidden');
      return;
    }
    if (res.passed) {
      box.className = 'rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 flex items-center gap-3';
      icon.className = 'w-9 h-9 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 font-bold';
      icon.textContent = '✓';
      text.className = 'text-sm font-bold text-emerald-700';
      text.textContent = res.label;
      if (alertBox) alertBox.classList.add('hidden');
    } else {
      box.className = 'rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 flex items-center gap-3';
      icon.className = 'w-9 h-9 rounded-full bg-rose-500 text-white flex items-center justify-center shrink-0 font-bold';
      icon.textContent = '!';
      text.className = 'text-sm font-bold text-rose-700';
      text.textContent = res.label;
      if (alertTitle) alertTitle.textContent = res.title;
      if (alertDetail) alertDetail.textContent = res.detail;
      if (alertBox) alertBox.classList.remove('hidden');
    }
  }

  function switchSubTab(tab) {
    const entryEl = document.getElementById('tab-entry');
    const reportEl = document.getElementById('tab-report');
    const btnEntry = document.getElementById('nav-btn-entry');
    const btnReport = document.getElementById('nav-btn-report');
    const isEntry = tab === 'entry';
    if (entryEl) entryEl.classList.toggle('hidden', !isEntry);
    if (reportEl) reportEl.classList.toggle('hidden', isEntry);
    if (btnEntry) {
      btnEntry.setAttribute('aria-selected', String(isEntry));
      btnEntry.className = isEntry
        ? 'flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 sm:px-6 py-2.5 text-sm sm:text-base font-bold rounded-t-xl transition-all bg-[#eef6f8] text-teal-800 shadow-sm'
        : 'flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 sm:px-6 py-2.5 text-sm sm:text-base font-bold rounded-t-xl transition-all bg-teal-800/40 text-teal-50 hover:bg-teal-800/60';
    }
    if (btnReport) {
      btnReport.setAttribute('aria-selected', String(!isEntry));
      btnReport.className = !isEntry
        ? 'flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 sm:px-6 py-2.5 text-sm sm:text-base font-bold rounded-t-xl transition-all bg-[#eef6f8] text-teal-800 shadow-sm'
        : 'flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 sm:px-6 py-2.5 text-sm sm:text-base font-bold rounded-t-xl transition-all bg-teal-800/40 text-teal-50 hover:bg-teal-800/60';
    }
    if (!isEntry) {
      populateReportPoints();
      renderMonthlyReport();
    }
  }

  function handleImageSelected(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 400;
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w > maxW) { h = Math.round((h * maxW) / w); w = maxW; }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        currentPhotoDataUrl = canvas.toDataURL('image/jpeg', 0.65);
        document.getElementById('preview-img').src = currentPhotoDataUrl;
        document.getElementById('preview-file-meta').textContent = file.name || 'ภาพถ่ายหลอดทดสอบ';
        document.getElementById('photo-upload-bar').classList.add('hidden');
        document.getElementById('photo-preview-bar').classList.remove('hidden');
        if (apiBridge) apiBridge.toast('แนบและย่อขนาดภาพหลักฐานเรียบร้อยแล้ว');
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function clearPhoto() {
    currentPhotoDataUrl = '';
    const img = document.getElementById('preview-img');
    if (img) img.src = '';
    document.getElementById('photo-preview-bar').classList.add('hidden');
    document.getElementById('photo-upload-bar').classList.remove('hidden');
  }

  function openPhotoPreview(src, caption) {
    if (!src || !src.startsWith('data:image/')) return;
    document.getElementById('photo-modal-img').src = src;
    document.getElementById('photo-modal-caption').textContent = caption || 'ภาพหลักฐานหลอดทดสอบคลอรีน';
    const modal = document.getElementById('photo-modal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  function resetForm(keepInspector) {
    editingId = null;
    document.getElementById('edit-mode-banner').classList.add('hidden');
    document.getElementById('chlorine-submit-text').textContent = 'บันทึกข้อมูลลง Google Sheets';
    document.getElementById('point-input').value = '';
    document.getElementById('clear-point-btn').classList.add('hidden');
    document.getElementById('chlorine-value').value = '';
    document.getElementById('record-remarks').value = '';
    const now = new Date();
    const dIso = formatDateISO(now);
    document.getElementById('record-date').value = dIso;
    document.getElementById('record-time').value = formatTimeHHMM(now);
    updateThaiDatePreview(dIso);
    if (!keepInspector) {
      document.getElementById('inspector-name').value = '';
    }
    clearPhoto();
    updateScaleAndSwatches('');
    selectPipeZone('mid', false);
  }

  function startEditRecord(id) {
    const rec = allRecords.find((r) => r.id === id);
    if (!rec) return;
    editingId = rec.id;
    document.getElementById('edit-mode-banner').classList.remove('hidden');
    document.getElementById('chlorine-submit-text').textContent = 'อัปเดตข้อมูลลง Google Sheets';
    document.getElementById('point-input').value = rec.point;
    document.getElementById('clear-point-btn').classList.remove('hidden');
    document.getElementById('record-date').value = rec.date;
    document.getElementById('record-time').value = formatDisplayTime(rec.time).replace('-', '08:00');
    updateThaiDatePreview(rec.date);
    document.getElementById('chlorine-value').value = Number(rec.value).toFixed(2);
    document.getElementById('record-remarks').value = rec.remarks || '';
    document.getElementById('inspector-name').value = rec.inspector || '';
    selectPipeZone(rec.pipeZone || 'mid', false);
    updateScaleAndSwatches(rec.value);
    if (rec.photoThumb && rec.photoThumb.startsWith('data:image/')) {
      currentPhotoDataUrl = rec.photoThumb;
      document.getElementById('preview-img').src = rec.photoThumb;
      document.getElementById('preview-file-meta').textContent = 'ภาพหลักฐานเดิมที่บันทึกไว้';
      document.getElementById('photo-upload-bar').classList.add('hidden');
      document.getElementById('photo-preview-bar').classList.remove('hidden');
    } else {
      clearPhoto();
    }
    switchSubTab('entry');
    document.getElementById('chlorine-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderRecentRecords() {
    const listEl = document.getElementById('recent-records-list');
    const pill = document.getElementById('recent-count-pill');
    if (pill) pill.textContent = `${allRecords.length} รายการ`;
    if (!listEl) return;

    if (allRecords.length === 0) {
      listEl.innerHTML = '<div class="p-8 text-center text-sm text-slate-400">ยังไม่มีข้อมูลการตรวจวัดคลอรีนในฐานข้อมูล</div>';
      return;
    }

    listEl.innerHTML = allRecords.slice(0, 30).map((r) => {
      const z = PIPE_ZONES[r.pipeZone] || PIPE_ZONES.mid;
      const badge = r.passed
        ? '<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-700">ผ่านเกณฑ์</span>'
        : '<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-700">ไม่ผ่านเกณฑ์</span>';
      const srcTag = r.origin === 'source'
        ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-500">ชีตต้นทาง</span>'
        : '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-teal-50 text-teal-700">OHS Master</span>';
      const photoBtn = r.photoThumb && r.photoThumb.startsWith('data:image/')
        ? `<button type="button" data-cl-photo="${escapeHTML(r.id)}" class="px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 text-xs font-semibold">ดูภาพ</button>`
        : '';
      const actions = r.origin === 'master'
        ? `<button type="button" data-cl-edit="${escapeHTML(r.id)}" class="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 text-xs font-semibold">แก้ไข</button>
           <button type="button" data-cl-del="${escapeHTML(r.id)}" class="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold">ลบ</button>`
        : '';
      return `
        <div class="p-4 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50 transition">
          <div class="space-y-1 min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-bold text-slate-800 text-sm">${escapeHTML(r.point)}</span>
              <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${z.badgeClass}">${escapeHTML(z.label)}</span>
              ${badge}
              ${srcTag}
            </div>
            <p class="text-xs text-slate-500">${escapeHTML(r.date)} เวลา ${escapeHTML(formatDisplayTime(r.time))} น. • ค่าคลอรีน <strong class="text-slate-800">${Number(r.value).toFixed(2)} mg/L</strong> • ผู้ตรวจ: ${escapeHTML(r.inspector || '-')}</p>
            ${r.remarks ? `<p class="text-xs text-slate-600">หมายเหตุ: ${escapeHTML(r.remarks)}</p>` : ''}
          </div>
          <div class="flex items-center gap-1.5 shrink-0">${photoBtn}${actions}</div>
        </div>
      `;
    }).join('');
  }

  function populateReportPoints() {
    const zoneSel = document.getElementById('report-zone-select').value;
    const ptSel = document.getElementById('report-point-select');
    const prevVal = ptSel.value;
    const filtered = zoneSel === 'all' ? allRecords : allRecords.filter((r) => r.pipeZone === zoneSel);
    const uniquePoints = Array.from(new Set(filtered.map((r) => r.point).filter(Boolean)));

    ptSel.innerHTML = '';
    const optAll = document.createElement('option');
    optAll.value = 'all';
    optAll.textContent = 'ทุกจุดตรวจ (ตามช่วงแนวท่อที่เลือก)';
    ptSel.appendChild(optAll);
    uniquePoints.forEach((p) => {
      const o = document.createElement('option');
      o.value = p;
      o.textContent = p;
      ptSel.appendChild(o);
    });
    if (uniquePoints.includes(prevVal)) ptSel.value = prevVal;
  }

  function renderMonthlyReport() {
    const zoneVal = document.getElementById('report-zone-select').value;
    const pointVal = document.getElementById('report-point-select').value;
    const monthIdx = Number(document.getElementById('report-month-select').value);
    const yearBE = Number(document.getElementById('report-year-select').value);
    const yearAD = yearBE - 543;
    const ymPrefix = `${yearAD}-${pad2(monthIdx + 1)}`;

    document.getElementById('sheet-point-name').textContent = pointVal === 'all' ? 'ทุกจุดตรวจ' : pointVal;
    document.getElementById('sheet-zone-name').textContent = zoneVal === 'all' ? 'ทุกช่วงแนวท่อ (ต้นท่อ/กลางท่อ/ปลายท่อ)' : PIPE_ZONES[zoneVal].printLabel;
    document.getElementById('sheet-month-name').textContent = THAI_MONTHS[monthIdx];
    document.getElementById('sheet-year-be').textContent = String(yearBE);

    const monthRecs = allRecords.filter((r) => {
      if (!r.date || !r.date.startsWith(ymPrefix)) return false;
      if (zoneVal !== 'all' && r.pipeZone !== zoneVal) return false;
      if (pointVal !== 'all' && r.point !== pointVal) return false;
      return true;
    });

    const byDay = {};
    monthRecs.forEach((r) => {
      const dayNum = Number(r.date.split('-')[2]);
      if (!byDay[dayNum]) byDay[dayNum] = [];
      byDay[dayNum].push(r);
    });

    const daysInMonth = new Date(yearAD, monthIdx + 1, 0).getDate();
    const tbody = document.getElementById('report-table-body');
    let totalDays = 0;
    let passDays = 0;
    let failDays = 0;
    const rowsHtml = [];

    for (let d = 1; d <= 31; d++) {
      if (d > daysInMonth) {
        rowsHtml.push(`<tr class="bg-slate-50/70"><td class="text-center text-slate-400">${d}</td><td colspan="5" class="text-center text-slate-300">-</td><td class="no-print text-center text-slate-300">-</td></tr>`);
        continue;
      }
      const dayRecs = byDay[d];
      if (!dayRecs || dayRecs.length === 0) {
        rowsHtml.push(`<tr><td class="text-center font-semibold">${d}</td><td class="text-center text-slate-300"></td><td class="text-center text-slate-300"></td><td class="text-center text-slate-300"></td><td></td><td></td><td class="no-print text-center text-slate-300">-</td></tr>`);
      } else {
        totalDays++;
        const dayAllPassed = dayRecs.every((r) => r.passed);
        if (dayAllPassed) passDays++; else failDays++;

        dayRecs.forEach((rec, idx) => {
          const evalText = rec.passed ? 'ผ่านเกณฑ์' : (rec.status === 'fail_high' ? 'ไม่ผ่าน (สูง)' : 'ไม่ผ่าน (ต่ำ)');
          const evalCls = rec.passed ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold';
          const ptPrefix = pointVal === 'all' ? `[${rec.point}] ` : '';
          const photoCell = rec.photoThumb && rec.photoThumb.startsWith('data:image/')
            ? `<button type="button" data-cl-photo="${escapeHTML(rec.id)}" class="text-sky-600 underline text-[11px] font-bold">ดูภาพ</button>`
            : '<span class="text-slate-300">-</span>';
          rowsHtml.push(`
            <tr>
              <td class="text-center font-bold">${idx === 0 ? d : ''}</td>
              <td class="text-center">${escapeHTML(formatDisplayTime(rec.time))}</td>
              <td class="text-center font-bold">${Number(rec.value).toFixed(2)}</td>
              <td class="text-center ${evalCls}">${escapeHTML(evalText)}</td>
              <td>${escapeHTML(ptPrefix + (rec.remarks || '-'))}</td>
              <td class="text-center">${escapeHTML(rec.inspector || '-')}</td>
              <td class="no-print text-center">${photoCell}</td>
            </tr>
          `);
        });
      }
    }
    tbody.innerHTML = rowsHtml.join('');

    const pct = totalDays > 0 ? ((passDays / totalDays) * 100).toFixed(1) : '0.0';
    document.getElementById('sum-total-days').textContent = String(totalDays);
    document.getElementById('sum-pass-days').textContent = String(passDays);
    document.getElementById('sum-pass-pct').textContent = pct;
    document.getElementById('sum-fail-days').textContent = String(failDays);
  }

  function exportMonthlyCsv() {
    const zoneVal = document.getElementById('report-zone-select').value;
    const pointVal = document.getElementById('report-point-select').value;
    const monthIdx = Number(document.getElementById('report-month-select').value);
    const yearBE = Number(document.getElementById('report-year-select').value);
    const yearAD = yearBE - 543;
    const ymPrefix = `${yearAD}-${pad2(monthIdx + 1)}`;

    const rows = allRecords.filter((r) => {
      if (!r.date || !r.date.startsWith(ymPrefix)) return false;
      if (zoneVal !== 'all' && r.pipeZone !== zoneVal) return false;
      if (pointVal !== 'all' && r.point !== pointVal) return false;
      return true;
    });

    const csvCell = (v) => `"${String(v === null || v === undefined ? '' : v).replace(/"/g, '""')}"`;
    const header = ['รหัส', 'วันที่', 'เวลา', 'แนวท่อ', 'จุดตรวจ', 'ค่าคลอรีน (mg/L)', 'ผลการประเมิน', 'หมายเหตุ/การแก้ไข', 'ผู้ตรวจวัด'];
    const lines = [header.map(csvCell).join(',')];
    rows.forEach((r) => {
      const z = PIPE_ZONES[r.pipeZone] || PIPE_ZONES.mid;
      lines.push([r.id, r.date, formatDisplayTime(r.time), z.label, r.point, Number(r.value).toFixed(2), r.passed ? 'ผ่านเกณฑ์' : 'ไม่ผ่านเกณฑ์', r.remarks || '', r.inspector || ''].map(csvCell).join(','));
    });

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chlorine_report_${ymPrefix}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    if (apiBridge) apiBridge.toast('ส่งออกไฟล์ CSV รายงานคลอรีนเรียบร้อยแล้ว');
  }

  async function handleFormSubmit(e) {
    e.preventDefault();
    if (!apiBridge) return;
    const point = document.getElementById('point-input').value.trim();
    const date = document.getElementById('record-date').value;
    const time = document.getElementById('record-time').value;
    const rawVal = document.getElementById('chlorine-value').value;
    const remarks = document.getElementById('record-remarks').value.trim();
    const inspector = document.getElementById('inspector-name').value.trim();

    const valNum = parseFloat(rawVal);
    if (!point || !date || !time || isNaN(valNum) || valNum < 0 || valNum > 5 || !inspector) {
      apiBridge.toast('กรุณากรอกข้อมูลการตรวจวัดคลอรีนให้ครบและถูกต้อง (0.00–5.00 mg/L)', true);
      return;
    }

    const submitBtn = document.getElementById('chlorine-submit-btn');
    submitBtn.disabled = true;
    setSyncBadge('loading', 'กำลังบันทึกลง Google Sheets...');

    try {
      const payload = {
        id: editingId || `CL-${Date.now()}`,
        originalId: editingId || '',
        date: sanitizeForSheet(date),
        time: "'" + String(time).replace(/^'/, '').trim(),
        pipeZone: selectedZone,
        point: sanitizeForSheet(point),
        value: Math.round(valNum * 100) / 100,
        remarks: sanitizeForSheet(remarks),
        inspector: sanitizeForSheet(inspector),
        photoThumb: currentPhotoDataUrl || ''
      };
      const action = editingId ? 'update' : 'create';
      const resp = await apiBridge.callApi({ action, system: 'chlorine', data: payload });
      if (resp.status !== 'success') throw new Error(resp.message || 'บันทึกข้อมูลไม่สำเร็จ');

      try { localStorage.setItem(STORAGE_INSPECTOR_KEY, inspector); } catch (err) {}
      apiBridge.toast(editingId ? 'อัปเดตผลตรวจคลอรีนลง Google Sheets เรียบร้อยแล้ว' : 'บันทึกผลตรวจคลอรีนลง Google Sheets เรียบร้อยแล้ว');
      resetForm(true);
      await loadFromServer(true);
      apiBridge.onDataMutated();
    } catch (err) {
      setSyncBadge('error', 'บันทึกไม่สำเร็จ');
      apiBridge.toast(err.message || 'เกิดข้อผิดพลาดในการบันทึกข้อมูลคลอรีน', true);
    } finally {
      submitBtn.disabled = false;
    }
  }

  function setSyncBadge(mode, text) {
    const dot = document.getElementById('sync-status-dot');
    const lbl = document.getElementById('sync-status-text');
    if (lbl) lbl.textContent = text;
    if (dot) {
      dot.className = 'w-2 h-2 rounded-full ' + (mode === 'loading' ? 'bg-amber-300 animate-pulse' : (mode === 'error' ? 'bg-rose-400' : 'bg-emerald-300'));
    }
  }

  async function loadFromServer(nocache) {
    if (!apiBridge) return;
    setSyncBadge('loading', 'กำลังโหลดข้อมูลจาก Google Sheets...');
    try {
      const resp = await apiBridge.callApi({ action: 'getData', system: 'chlorine', nocache: Boolean(nocache) });
      if (resp.status !== 'success') throw new Error(resp.message || 'ไม่สามารถโหลดข้อมูลคลอรีนได้');
      allRecords = (resp.data && Array.isArray(resp.data.records)) ? resp.data.records : [];
      setSyncBadge('ready', `เชื่อมต่อ Google Sheets (${allRecords.length} รายการ)`);
      renderRecentRecords();
      populateReportPoints();
      renderMonthlyReport();
    } catch (err) {
      setSyncBadge('error', 'โหลดข้อมูลไม่สำเร็จ');
      apiBridge.toast(err.message || 'โหลดข้อมูลคลอรีนล้มเหลว', true);
    }
  }

  function bindOnce() {
    if (initialized) return;
    initialized = true;

    // Month & Year selectors
    const now = new Date();
    const mSel = document.getElementById('report-month-select');
    const ySel = document.getElementById('report-year-select');
    if (mSel) {
      mSel.innerHTML = THAI_MONTHS.map((m, i) => `<option value="${i}" ${i === now.getMonth() ? 'selected' : ''}>${m}</option>`).join('');
      mSel.addEventListener('change', renderMonthlyReport);
    }
    if (ySel) {
      const curBE = now.getFullYear() + 543;
      ySel.innerHTML = [curBE - 1, curBE, curBE + 1].map((y) => `<option value="${y}" ${y === curBE ? 'selected' : ''}>${y}</option>`).join('');
      ySel.addEventListener('change', renderMonthlyReport);
    }

    document.getElementById('nav-btn-entry').addEventListener('click', () => switchSubTab('entry'));
    document.getElementById('nav-btn-report').addEventListener('click', () => switchSubTab('report'));

    document.querySelectorAll('.pipe-zone-card').forEach((card) => {
      card.addEventListener('click', () => selectPipeZone(card.dataset.zone, false));
    });

    document.querySelectorAll('.quick-point-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('point-input').value = btn.dataset.point;
        document.getElementById('clear-point-btn').classList.remove('hidden');
        selectPipeZone(btn.dataset.zone, true);
      });
    });

    const pointInput = document.getElementById('point-input');
    pointInput.addEventListener('input', () => {
      document.getElementById('clear-point-btn').classList.toggle('hidden', !pointInput.value.trim());
      const detected = detectPipeZoneFromText(pointInput.value);
      if (detected) selectPipeZone(detected, true);
    });
    document.getElementById('clear-point-btn').addEventListener('click', () => {
      pointInput.value = '';
      document.getElementById('clear-point-btn').classList.add('hidden');
      pointInput.focus();
    });

    const dateInput = document.getElementById('record-date');
    dateInput.addEventListener('change', () => updateThaiDatePreview(dateInput.value));
    document.getElementById('btn-set-now-time').addEventListener('click', () => {
      document.getElementById('record-time').value = formatTimeHHMM(new Date());
    });

    document.querySelectorAll('.color-swatch-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = parseFloat(btn.dataset.val);
        document.getElementById('chlorine-value').value = v.toFixed(2);
        updateScaleAndSwatches(v);
        evaluateCurrentInput();
      });
    });
    document.getElementById('chlorine-value').addEventListener('input', (e) => {
      updateScaleAndSwatches(e.target.value);
      evaluateCurrentInput();
    });

    document.getElementById('btn-camera-photo').addEventListener('click', () => document.getElementById('camera-file-input').click());
    document.getElementById('btn-gallery-photo').addEventListener('click', () => document.getElementById('gallery-file-input').click());
    document.getElementById('camera-file-input').addEventListener('change', (e) => { if (e.target.files[0]) handleImageSelected(e.target.files[0]); e.target.value = ''; });
    document.getElementById('gallery-file-input').addEventListener('change', (e) => { if (e.target.files[0]) handleImageSelected(e.target.files[0]); e.target.value = ''; });
    document.getElementById('btn-remove-photo').addEventListener('click', clearPhoto);
    document.getElementById('btn-view-current-photo').addEventListener('click', () => openPhotoPreview(currentPhotoDataUrl, 'ภาพหลักฐานหลอดทดสอบ'));
    document.getElementById('preview-img').addEventListener('click', () => openPhotoPreview(currentPhotoDataUrl, 'ภาพหลักฐานหลอดทดสอบ'));

    document.getElementById('chlorine-form').addEventListener('submit', handleFormSubmit);
    document.getElementById('btn-reset-chlorine').addEventListener('click', () => resetForm(true));
    document.getElementById('btn-cancel-chlorine-edit').addEventListener('click', () => resetForm(true));

    document.getElementById('report-zone-select').addEventListener('change', () => { populateReportPoints(); renderMonthlyReport(); });
    document.getElementById('report-point-select').addEventListener('change', renderMonthlyReport);
    document.getElementById('btn-chlorine-csv').addEventListener('click', exportMonthlyCsv);
    document.getElementById('btn-chlorine-print').addEventListener('click', () => window.print());

    // Event delegation for edit/delete/photo buttons
    document.getElementById('view-chlorine').addEventListener('click', (e) => {
      const photoBtn = e.target.closest('[data-cl-photo]');
      if (photoBtn) {
        const rec = allRecords.find((r) => r.id === photoBtn.dataset.clPhoto);
        if (rec) openPhotoPreview(rec.photoThumb, `${rec.point} (${rec.date} ${rec.time}) • ${Number(rec.value).toFixed(2)} mg/L`);
        return;
      }
      const editBtn = e.target.closest('[data-cl-edit]');
      if (editBtn) {
        startEditRecord(editBtn.dataset.clEdit);
        return;
      }
      const delBtn = e.target.closest('[data-cl-del]');
      if (delBtn && apiBridge) {
        const id = delBtn.dataset.clDel;
        apiBridge.confirmDelete(`รายการตรวจคลอรีน (${id})`, async () => {
          const resp = await apiBridge.callApi({ action: 'delete', system: 'chlorine', data: { id } });
          if (resp.status !== 'success') throw new Error(resp.message || 'ลบไม่สำเร็จ');
          apiBridge.toast('ลบรายการตรวจคลอรีนออกจาก Google Sheets เรียบร้อยแล้ว');
          await loadFromServer(true);
          apiBridge.onDataMutated();
        });
      }
    });

    resetForm(false);
    try {
      const last = localStorage.getItem(STORAGE_INSPECTOR_KEY);
      if (last) document.getElementById('inspector-name').value = last;
    } catch (e) {}
  }

  Object.defineProperty(window, '__OHS_CHLORINE_INIT__', {
    value: function (bridge) {
      if (apiBridge) return; // Lock bridge once initialized
      apiBridge = bridge;
      bindOnce();
      return { load: loadFromServer };
    },
    writable: false,
    configurable: false
  });
})();
