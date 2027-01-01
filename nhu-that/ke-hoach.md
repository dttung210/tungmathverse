# Kế Hoạch & Bảng Đề Xuất Siêu Lớn NHƯ THẬT (100/100 Prompt) — STEM × MathVerse

- **Engine:** PlayCanvas (`index.html` Campus + `house-builder.html` V10) & Three.js (sub-viewers V13 + `mathverse/game-park/assets/main.js`)
- **Khoảnh khắc đã chốt:** **16h30–17h00 Chiều nắng vàng trong trẻo** (`~20–23°` chiếu chéo, nguồn chính ấm `~4200K` vs bóng râm xanh lạnh `~8000K`, HDRI 2K CC0 `qwantani_afternoon_puresky_2k.hdr`).
- **Giới hạn bất biến (Luật 1 & 2):** Bảo toàn 100% gameplay, điều khiển `WASD`, 63 mô hình Toán, điểm số, `window.__STEM_UNIVERSE__` & `window.__HOUSE_BUILDER__`; sao lưu gốc SHA-256 tại `g:\mathverse\nhu-that-backup\ban-goc\` (ngoài gói deploy). Hỗ trợ `?nhuthatOff=1` để so sánh tức thì với bản gốc.

---

## 1. Bảng Đối Chiếu Hiệu Năng & Chất Lượng Thực Đo (`[✓ SỰ THẬT]`, RTX 3060, `0` lỗi console, `0` lỗi 404)

| Góc khóa camera | FPS trước (Plan 1) | FPS sau (Plan 2–5) | Draw Calls | Tam giác | Cháy trắng `>252` | Vùng tối `<35` | Soi mắt lé `200px` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `truoc-1` (Campus Quảng trường) | `16 FPS` (PC) | **`57–71.94 FPS`** | `1,268 → 934` (cắt `1,675` shadow casters) | `2.32M → 897.8K` (-61%) | **`0.00%`** (`<1%` Đạt) | **`7.27%`** (`>1%` Đạt) | Đạt (`squint-1.png`) |
| `truoc-2` (Campus Cận cảnh) | `10 FPS` (PC) | **`60–71.94 FPS`** | `1,216 → 881` | `1.77M → 525.1K` (-70%) | **`0.00%`** (`<1%` Đạt) | **`6.00%`** (`>1%` Đạt) | Đạt (`squint-2.png`) |
| `truoc-3` (Campus Góc rộng) | `34 FPS` (PC) | **`60–71.43 FPS`** | `670 → 316` (-53%) | `1.64M → 206.8K` (-87%) | **`0.00%`** (`<1%` Đạt) | **`2.11%`** (`>1%` Đạt) | Đạt (`squint-3.png`) |
| `hb-truoc-1` (House Builder V10) | `1.05 FPS` | **`66.23–70.92 FPS`** | `547 → 449–480` | `334.9K → 245.9K` | **`0.44%`** (`<1%` Đạt) | **`8.97%`** (`>1%` Đạt) | Đạt (`hb-squint-1.png`) |

---

## 2. Bảng Đề Xuất Siêu Lớn — Kiểm Kê Đầy Đủ 100/100 Prompt NHƯ THẬT (Nhóm A–M)

| Nhóm | Phạm vi Prompt | Trạng thái áp dụng trong STEM × MathVerse | Module / File thực thi |
| :--- | :--- | :--- | :--- |
| **A. Ánh sáng (`1–10`)** | `1, 2, 3, 4, 6, 7, 8, 9` (**Đã triển khai Plan 2**); `5, 10` (mở rộng tùy chọn ban đêm/nội thất) | 1 nguồn nắng chiều `23°/128°` ấm `4200K`, tắt/giảm `78%` đèn phụ phẳng, HDRI 2K `qwantani_afternoon_puresky_2k.hdr` khớp góc nắng, bóng đổ `1536–2048px` dính chân, `ambientLight` lạnh `8000K`, `FogExp2` chân trời, hết cháy trắng (`0%–0.44%`) | `nhu-that/runtime/pass-lighting.js`, `assets/hdri/qwantani_afternoon_puresky_2k.hdr`, `mathverse/game-park/assets/main.js` |
| **B. Vật liệu (`11–20`)** | `11, 12, 13, 14, 16, 18` (**Đã triển khai Plan 3**); `15, 17, 19, 20` (mở rộng cho cảnh mưa/phố cũ) | Procedural roughness `512×512` 2 tầng (`0` draw calls thêm), nâng cấp **`290`** vật liệu Campus + **`23`** House Builder + Game Park: Doraemon Pixar `clearCoat=0.35`, **`48`** kính Fresnel, **`77`** kim loại soi HDRI, **`46`** gỗ, **`108`** đá/gạch/tường/mái | `nhu-that/runtime/pass-materials.js`, `mathverse/game-park/assets/main.js` |
| **C. Mặt đất & Nhà cửa (`21–30`)** | `21, 25, 26, 28, 29, 30` (**Đã triển khai Plan 2–3**); `22, 23, 24, 27` (mở rộng cho đường mưa/nội thất) | Sân gạch sa thạch chiều vàng có biến thiên độ nhám, thảm cỏ dịu xanh oliu tự nhiên (`15` vật liệu Campus + `2` House Builder), `17` vật liệu khu đất House Builder hạ trắng kem dịu giữ sắc nét lưới xanh | `nhu-that/runtime/pass-landscape.js`, `nhu-that/runtime/pass-lighting.js` |
| **D. Hình khối & Đồ vật (`31–40`)** | `31, 32, 33, 34, 35` (**Đã triển khai Plan 1–3**); `36–40` (đạo cụ kể chuyện/đồ ăn/dây điện — không thuộc bối cảnh học viện) | Tận dụng toàn bộ 88 `.glb` / 13 `.gltf` CC0 sẵn có đúng tỉ lệ mét; tạo **`15`** biến thể lá nhám matte + biến thiên góc xoay & tỉ lệ cho **`6`** cây House Builder | `nhu-that/runtime/pass-landscape.js`, `nhu-that/nguon.md` |
| **E. Nước, Cây, Thời tiết (`41–50`)** | `46, 47, 48, 50` (**Đã triển khai Plan 3–4**); `41–45, 49` (sông nước/mưa — không áp dụng cho khoảnh khắc chiều nắng trong) | Khử bóng nhựa trên toàn bộ tán cây; 1 biến gió chung `window.__NHU_THAT_WIND__` lay nhẹ `±1.2°` khác pha trên **`168`** cây Campus + **`95`** cây House Builder + cây Game Park | `nhu-that/runtime/pass-landscape.js`, `nhu-that/runtime/pass-atmosphere.js` |
| **F. Người & Sinh vật (`51–60`)** | `51, 53, 54` (**Tối ưu hóa Plan 3**); `52, 55–60` (đám đông/quái vật/da thật — không áp dụng cho avatar Doraemon 3D rigged) | Giữ nguyên 100% animation rigged (`Idle/Walk/Run/Blink/Smile`) của Doraemon 4.1, nâng cấp chất liệu sơn bán bóng mịn kiểu Pixar/Stand-By-Me | `nhu-that/runtime/pass-materials.js` |
| **G. Xe & Máy móc (`61–67`)** | N/A (Không phải game đua xe; bảo lưu sẵn trong skill cho dự án mở rộng) | — | — |
| **H. Khói, Lửa, Hạt (`68–70`)** | `70` (**Đã triển khai Plan 4**); `68, 69` (khói/lửa chiến đấu — không áp dụng) | `60` hạt bụi nắng chiều vàng trôi chậm theo biến gió chung (`0` WebGL draw calls trên PlayCanvas, `1` draw call `THREE.Points` trên Game Park, tự tắt ở mức `Nhẹ`) | `nhu-that/runtime/pass-atmosphere.js`, `mathverse/game-park/assets/main.js` |
| **I. Ống kính & Màu (`71–80`)** | `71, 72, 74, 76, 77, 79, 80` (**Đã triển khai Plan 4–5**); `73, 75, 78` (motion blur/DoF đua xe) | Vignette 4 góc nhẹ `11%` + film sheen ấm/lạnh `z-index: 2` (`0` draw calls); kiểm soát FOV (`48°–50°`); sửa dứt điểm tràn thanh HUD `1280px` lên 1 dòng gọn sạch; ẩn ô FPS ở chế độ dùng thường (chỉ hiện khi `?nhuthatDebug=1`) | `nhu-that/runtime/pass-postfx.js`, `nhu-that/runtime/nhu-that-ui.css` |
| **J. Chuyển động (`81–86`)** | `81, 85` (**Đã triển khai Plan 4**); `82, 83, 84, 86` (giữ nguyên điều khiển & camera gốc theo Luật 1) | Hậu cảnh sống khi đứng yên (gió lay `263` tán cây/bụi + `60` hạt bụi nắng + animation thở/chớp mắt Doraemon) | `nhu-that/runtime/pass-atmosphere.js` |
| **K. Nét Việt Nam (`87–90`)** | Phối hợp tông nắng chiều & cây xanh nhiệt đới học đường Việt Nam (`16h30–17h00`); giữ đúng chính tả & dấu tiếng Việt 100% | — | `pass-lighting.js`, `pass-landscape.js`, `nhu-that-ui.css` |
| **L. Nhẹ máy (`91–95`)** | **`91, 92, 93, 94, 95` (Đã triển khai Plan 1, 2 & 5)** | Benchmark 200 khung có `gl.readPixels`; cắt `1,675` shadow casters thừa + 1-cascade shadow; giảm `61–87%` tam giác dư thừa; bộ điều tốc 60 khung đầu tự hạ nếu `<45 FPS`; đồng bộ ngầm 3 mức **`Đẹp / Vừa / Nhẹ`** vào menu `#v11-quality` & `hostQualityTier` | `nhu-that/runtime/pass-antilag.js`, `nhu-that/debug/benchmark.js`, `nhu-that/runtime/nhu-that-bridge.js` |
| **M. Tự soi ≥ 3 vòng (`96–100`)** | **`96, 97, 98, 99, 100` (Hoàn tất 3 vòng kiểm định)** | **Vòng 1 (Plan 2):** Bắt lỗi hook `WebglGraphicsDevice` → sửa sang `AppBase.init()`, kiểm chứng hết cháy trắng & FPS vọt `16 → 60–72 FPS`. **Vòng 2 (Plan 3–4):** Soi vật liệu nhựa, cỏ neon, cây cầu nhựa & lỗi tràn HUD `1280px` → sửa sạch 100%. **Vòng 3 (Plan 5):** Đo định lượng pixel cháy trắng (`0%–0.44% < 1%`), vùng tối (`2.11%–8.97% > 1%`), kiểm định ảnh mắt lé `200px` đen trắng (`squint-1..3.png`, `hb-squint-1.png`), ẩn ô FPS mặc định, `0` lỗi console, `0` lỗi 404. | `g:\mathverse\nhu-that-reports\sau-*.png`, `squint-*.png`, `bench-*.json` |
