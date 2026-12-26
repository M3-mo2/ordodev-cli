# AI Inference Providers Research Report (OrdoDev)

**Research date:** 2026-12-25 UTC (all fetches from this host; limits/pricing change frequently).
**Scope:** free or low-friction AI inference providers usable for OrdoDev: OpenAI-compatible streaming chat, tool calling, and context ≥32k where possible.
**Evidence:** structured summary in [`docs/ai-providers.json`](ai-providers.json); every fetch is indexed in [`docs/research/ai-providers/INDEX.md`](research/ai-providers/INDEX.md). Inline citations use bracket form `provider/label` for files under `docs/research/ai-providers/`. Labels: **[official]** = provider's own docs/pricing/terms (or directly fetched provider API catalog); **[third-party]** = Artificial Analysis or other external benchmark; **[unverified]** = not confirmed from public evidence or requires login/signup.

---

## 1. الملخص التنفيذي (Arabic Executive Summary)

بيانات هذا التقرير مأخوذة من مصادر رسمية تم جلبها بتاريخ **2026-12-25 UTC**، والحدود والأسعار وحصص المجاني تتغير باستمرار. **لم يتم إنشاء أي حساب أو تسجيل الدخول إلى أي مزوّد أثناء هذا البحث**؛ لذلك بعض تفاصيل مسار التسجيل (هل البطاقة مطلوبة؟ هل التحقق بالهاتف مطلوب؟) تظل **[unverified]**.

### أفضل 3 اختيارات

1. **Cloudflare Workers AI** — مجاني بلا بطاقة معلنة لخطة Workers Free: **10,000 Neurons/يوم**، وافتراضيًا **300 طلب/دقيقة** لتوليد النصوص، مع `@cf/zai-org/glm-4.7-flash` (سياق **131,072** توكن، وظائف Tools، Streaming، ZDR وعدم التدريب على محتوى العملاء). القياس الثالثي: **178 tok/s**، TTFT **8.13s** للاستدلال / **2.08s** بدون استدلال. نقطة قوة: GLM-4.7-Flash قوي للبرمجة + خصوصية ممتازة + حد يومي واضح. التحقق من التسجيل [unverified].
2. **Requesty** — **4 موديلات مجانية**، **200 طلب/يوم و20 RPM** للمنظمات الجديدة (ترتفع إلى **1,000/يوم و60 RPM** بعد الدفع)، **بدون بطاقة ائتمان**. يتيح Nemotron 3 Ultra/Lightning بسياق **1,048,576** توكن و65,536 إخراج، وGemma 4 31B بسياق 262,144؛ كلها تدعم Tools وStreaming. تحذير: مسارات NVIDIA المجانية تُبلغ عن `data_retention=true` (30 يومًا) و`data_used_for_training=true`.
3. **Z.ai / Zhipu (GLM)** — `glm-4.7-flash` و`glm-4.5-flash` و`glm-4.6v-flash` مجانية بالكامل (سعر الإدخال/الإخراج $0)، بسياق **200K** وإخراج يصل **128K**، مع Streaming وFunction Calling، وAPI متوافق مع OpenAI. شروط API للعملاء التجاريين: لا تدريب على المحتوى إلا للسلامة/إساءة الاستخدام/الرد على الملاحظات. حدود RPM/TPM الدقيقة تتطلب تسجيل الدخول [unverified].

### الوصيف (Runner-up)

**Alibaba Cloud Model Studio (Singapore)** — **1 مليون توكن مجاني لكل موديل لمدة 90 يومًا** للموديلات المشمولة للمستخدم الجديد (مثل `qwen4-max` و`qwen3.8-max` و`qwen3.8-flash` و`deepseek-v4-pro-0813`)، مع DeepSeek وQwen وKimi وGLM في الكتالوج. بعض الموديلات **لا** تحصل على حصة مجانية (مثل `deepseek-v4.1-flash-1214` و`kimi-k3.1-pro` و`glm-5.4`). يتطلب حساب Alibaba Cloud واستكمال بيانات الحساب؛ شروط التدريب/الخصوصية لم تُحسم من الصفحات المجلوبة، فتعامل معها بحذر.

### ما يجب تجنّبه أو الحذر منه

- **GitHub Models**: تم إيقافه بالكامل في **30 يوليو 2026** — لا API ولا كتالوج.
- **Mistral**: الخطة المجانية لا تشمل أي استخدام API؛ الطلبات تفشل بـ **HTTP 402 (code 2314)** حتى تضيف رصيدًا مدفوعًا.
- **AI/ML API**: صفحة الخطة المجانية تقول **"The Free Tier is currently paused."**
- **Hugging Face Inference Providers**: المستخدمون المجانيون لا يحصلون على رصيد شهري؛ يلزم شراء رصيد أو PRO ($2/شهر).
- **Pollinations**: مجاني بلا تسجيل لكن السياق الفعلي صغير (**16,000 حرف ≈ 4,000 توكن** ورد أقصى 1,500 توكن)، وموديل واحد فقط — غير مناسب لـ OrdoDev الذي يحتاج ≥32k.
- **Cerebras / SambaNova / Nebius / Hyperbolic**: تحتاج بطاقة/دفعًا مسبقًا (Cerebras: 5$ تجربة تنتهي بعد 30 يومًا وتتطلب وسيلة دفع؛ SambaNova: خطة Free تتطلب إضافة بطاقة وشراء رصيد؛ Nebius: فتح الفوترة ببطاقة إلزامي؛ Hyperbolic: حد أدنى $5 رصيد).
- **Chutes / RedPill / Parasail / Targon**: ليست مجانية فعليًا (رصيد مدفوع أو خطط من $10/شهر).
- **Token Harbor** (رغم قوة DeepSeek المجاني): مسارات `:free` قد تُحتفظ بها وتُقرأ وتُستخدم للتدريب من المزوّدين، والموظفون قد يقرؤون المحادثات المجانية — حذر الخصوصية.
- **Requesty** مسارات NVIDIA المجانية قد تستخدم البيانات للتدريب وتحتفظ بها 30 يومًا.

---

## 2. المقارنة (Comparison Table)

### 2.1 أفضل المرشحين (Best candidates)

| Provider | Free offer (credit or free models) | Card required? | Limits (RPM/TPM/RPD) | Streaming | Tool calling | Context | Speed evidence | Privacy/training | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Cloudflare Workers AI** | 10,000 Neurons/day on Workers Free; `glm-4.7-flash` not in paid-only list | No card stated for Workers Free; signup [unverified] | 300 RPM default text generation; paid-only models 20 RPM standard / 50 RPM prepaid credits; 10k Neurons/day | Yes | Yes (Function calling beta; model page) | 131,072 (`glm-4.7-flash`; Z.ai card 200K) | 178 tok/s; TTFT 8.13s reasoning / 2.08s non-reasoning [third-party] | ZDR for standard requests; no training on Customer Content | **Top pick** |
| **Requesty** | 4 free models; 200 RPD / 20 RPM new org; 1,000 RPD / 60 RPM paying | No | 200 RPD/20 RPM across free models; gateway uses in-flight limits for paid | Yes | Yes (all 4 free models) | 1,048,576 Nemotron; 262,144 Gemma; 131,072 nano | Nemotron 3 Ultra 143 tok/s, TTFT 3.54s; Gemma 4 31B 35 tok/s reasoning, TTFT 38.79s (3.44s non-reasoning) [third-party] | ZDR/logging off supported; free NVIDIA routes retain 30d + train; Gemma 30d retention, no training | **Top pick; privacy caution** |
| **Z.ai / Zhipu GLM** | `glm-4.7-flash`, `glm-4.5-flash`, `glm-4.6v-flash` Free ($0 in/out) | No card per docs; signup [unverified] | Exact RPM/TPM login-gated [unverified] | Yes | Yes | 200K; max output 128K | 178 tok/s; TTFT 8.13s / 2.08s [third-party] | API business terms: no training except abuse/safety/feedback | **Top pick; limits need login** |
| **Alibaba Model Studio** | 1M tokens/model for 90 days on eligible new-user models (`qwen4-max`, `qwen3.8-max`, `qwen3.8-flash`, `deepseek-v4-pro-0813`); others none | Account + account info; card not stated [unverified] | TPM dynamic tiers (Tier 1 Singapore): qwen4-max 5M, qwen3.8-flash 2.5M, deepseek-v4-pro-0813 1.2M | Yes | Yes | Up to 1M per request | No third-party speed evidence fetched | Data-use terms not resolved; caution | **Runner-up; strongest free DeepSeek/Qwen/Kimi/GLM quota** |
| **Token Harbor** | Free $0 tier; `deepseek-v4.1-flash:free`, `mimo-v2.6-flash:free`; free allowance rolling 7 days (percentage-only) | No | 60 RPM / 1,800 RPH per account; 100 RPM / 3,000 RPH per IP; 4 MB request | Yes | Yes (OpenAI-compatible; coding-agent/tool-call docs) | 1,048,576 / max output 128,000 (both free models) | DeepSeek free page: 137 tok/s median, TTFT P50 1.33s / P95 2.60s [official measurement] | Paid routes: no training by TH, providers own terms; free routes may be retained/read/trained by providers | **Best free DeepSeek; privacy caution** |
| **SiliconFlow** | `$1 in free credits`; no minimum commitment | Card not stated [unverified] | No public RPM/TPM table; 429 depends on tier | Yes | Yes (OpenAI tools) | 1,049K DeepSeek/Qwen3.8-2.4T/GLM/Kimi; 262K Qwen3.8-27B/Kimi K2.7-Code | No benchmark; vendor claims high-speed inference | Privacy policy treats interaction data as processor; no explicit no-train statement | **Good cheap DeepSeek/Qwen/GLM/Kimi** |
| **Groq** | Free plan (no credit) | No card for Free tier [unverified] | Free plan: 10 RPM / 100 RPD / 8K TPM / 200K TPD per text model | Yes | Yes | 131,072 on production text models | gpt-oss-120b ~500 tps; gpt-oss-20b ~1,000 tps (vendor) | No retention by default; ZDR available; 30-day abuse logs opt-out; US GCP | **Very fast; small daily token cap** |
| **Cerebras** | $5 trial credit, expires 30 days; no permanent free tier | **Yes** (verified payment method) | Free Trial: gpt-oss-120b 5 RPM / 30K uncached TPM / 1M TPD; qwen-3.8-27b 300 RPM / 150K TPM / 750K total TPM | Yes | Yes | 64K free / 131K paid (gpt-oss); 64K/128K Qwen; 64K/262K Inkling | ~3,000 tok/s gpt-oss-120b; ~1,850 tok/s Qwen 3.8 27B (vendor) | Privacy not captured in fetched evidence [unverified] | **Fastest, but card + 30-day trial only** |
| **Vercel AI Gateway** | $5/month included AI Gateway credits; free-tier eligible models | Vercel team account; card not stated for free credits [unverified] | Free tier has lower per-model rate limits; paid raises/removes | Yes | Yes | Varies by model | No captured benchmark; catalog has latency | ZDR/Audited ZDR available on paid credits/Pro; per-model flags | **Useful $5/mo; free eligible models limited** |
| **NVIDIA NIM** | Free inference / free serverless APIs for development | NVIDIA account; card not stated [unverified] | Numeric limits login-gated, not publicly found [unverified] | Yes (OpenAI-compatible) | OpenAI-compatible; tools not explicitly captured [unverified] | Varies by model | No benchmark captured | NVIDIA terms fetched; data-use not extracted [unverified] | **Good dev catalog; limits opaque** |
| **OpenRouter** | 25+ free models; 50 RPD (<$10 credits) / 1,000 RPD (≥$10 credits), 20 RPM | No card needed for free models; account | 20 RPM; 50 RPD or 1,000 RPD free models | Yes | Yes (model-dependent) | Varies | No captured number | No training; ZDR routing on every plan | **Good fallback; tight free caps** |
| **Google AI Studio** | Free tier exists for some models | Google account; card/region [unverified] | Per-project dynamic/spend-based, dashboard-gated [unverified exact] | Yes | Yes (Gemini tools) | Model-dependent | No captured speed | Content used to improve Google products | **Avoid for private code; limits opaque** |
| **OVHcloud AI Endpoints** | $200 Public Cloud free trial voucher (first project, 1 month) + free sandbox testing; token-billed API | Card required for voucher (saved payment method); account | 400 RPM per project (Base); Batch 50% price | Yes (OpenAI-compatible) | OpenAI standard; tool calling not explicit in fetched text [unverified] | >20 open-weight models incl. DeepSeek 4.1 Flash 1017 | No benchmark captured | EU-hosted; data never used to train; keep only billing-necessary | **Good EU privacy/trial; voucher conditions** |
| **SambaNova** | Free plan requires adding payment method and purchasing credits; no card-free credit documented | **Yes** (to use Free plan) | Rate-limit docs 403/404; not extracted [unverified] | Yes (OpenAI compat docs nav) | Yes (function calling docs nav) [unverified text] | Models: GLM-5.3, MiniMax-M3.1-Flash, gemma-4-31B-it, gpt-oss-120b | No benchmark captured | Privacy not captured [unverified] | **Not free in practice; skip** |
| **Azure Foundry** | $200 credit for 30 days + free services | **Yes** (card/phone verification; $1 temporary hold) | Per-model; not captured | Yes | Yes (Azure OpenAI tools) [unverified from fetched] | Model-dependent | No benchmark captured | Microsoft terms; not verified | **Trial only; card + phone** |
| **AWS Bedrock** | Up to $200 credits ($100 immediately + earn $100) over 6 months for new Free Tier accounts | AWS account; card not in fetched text [unverified] | Per-model; not captured | Yes | Yes (model-dependent) [unverified from fetched] | Model-dependent | No benchmark captured | AWS terms; not verified | **Trial credits; not no-card free** |
| **Oracle OCI Generative AI** | $300 cloud credit for 30 days + Always Free services | **Yes** (credit/debit card; no prepaid/virtual) | Not captured; capacity limits | Yes? OpenAI-compatible endpoints listed | Tools not in fetched text [unverified] | Model-dependent | No benchmark captured | Not verified | **Trial; card required** |
| **DeepSeek direct** | No free credit documented; pay-as-you-go | Account/card [unverified] | Concurrency 2,500 flash / 500 pro; no RPM/TPM published | Yes | Yes (tool calls) | 1M; max output 384K | No benchmark captured; off-peak pricing | Not verified from fetched txt | **Best direct DeepSeek but paid** |
| **Pollinations** | Free anonymous, no signup; 100 text replies/day, one at a time ≥45s apart; $0.01/req via x402 | No | 100/day/IP; 16,000-char prompt (~4k tokens); 1,500-token reply | Yes (`stream=true`) | Model JSON says `tools: true` [unverified behavior] | ~4k prompt effective | No benchmark captured | Cached results public to URL; no uptime guarantee | **Too small context for OrdoDev; quick tests only** |
| **Puter** | User-pays: $0 to developer, users cover their own AI via Puter account | No API key; client-side JS SDK | No limits captured | JS API; not raw OpenAI endpoint [unverified] | Not verified | 500+ models | No benchmark captured | User-pays; privacy not captured | **Not a drop-in server API; skip for CLI** |
| **Hugging Face Inference Providers** | Free users: **no monthly credits**; PRO $2/mo; pay-as-you-go credits required | Paid credits or PRO purchase | Provider rate limits; no HF markup | Yes | Yes (tool calling capability) | 200+ models incl. DeepSeek-V4.1-Flash | No benchmark captured | Provider-dependent | **Not free for free accounts** |
| **Mistral** | Free plan has **no API usage**; API keys get HTTP 402 code 2314 | Paid plan/credits | Token/min + req/sec per model in Admin Panel | Yes | Yes | Model-dependent; Devstral coding | No benchmark captured | ZDR admin feature | **Avoid for free API** |
| **AI/ML API** | Free tier **paused** | Top-ups by card/crypto | Not captured | Yes | Yes (function calling docs) | Model-dependent | No benchmark captured | Not captured | **Avoid/not free** |
| **GitHub Models** | **Retired 30 July 2026** | N/A | N/A | N/A | N/A | N/A | N/A | N/A | **Avoid (dead)** |

### 2.2 مزودون إضافيون تمت مراجعتهم (Additional providers reviewed)

| Provider | Free offer | Card? | Limits / notes | Verdict |
| --- | --- | --- | --- | --- |
| **Chutes** | Prepaid credits only; no free credit documented | Paid credits | OpenAI-compatible `https://llm.chutes.ai/v1`; streaming + tool calling; TEE encrypted inference for marked models; rate limit page 404 | Pay-as-you-go; skip for free |
| **Nebius Token Factory** | No public free credit; promo codes possible | **Yes** — billing setup mandatory (bank card) | Baseline 60 RPM / 400K TPM, dynamic up to 4× with 15-min windows; DeepSeek/GLM/Kimi; `https://api.tokenfactory.nebius.com/v1/` | Paid; not free |
| **Novita AI** | No free credit documented | Card for top-up | `https://api.novita.ai/openai/v1`; DeepSeek/GLM/Kimi/Qwen; streaming + function calling; rate-limit page 404 | Paid; not free |
| **Hyperbolic** | No free credit; minimum $5 balance required for inference | Yes (min $5) | 600 RPM/account; `https://api.hyperbolic.ai/inference/v1`; streaming | Paid; not free |
| **DeepInfra** | No free credit documented | Yes for paid use | 100+ models; DeepSeek V4.1 1M context from $0.098/$0.294 per 1M; OpenAI-compatible `https://api.deepinfra.com/v1/openai`; streaming/tools | Paid; price-competitive |
| **MiniMax** | No free credit documented | Paid | MiniMax-M4 200 RPM / 10M TPM (other rows blank in extracted text); OpenAI/Anthropic compatible; MiniMax M4/M3.1 Flash/DeepSeek-Flash | Paid; not free |
| **Moonshot / Kimi** | No free credits documented; file APIs temporarily free | Paid | K3 series 1,048,576 context; K2 262,144 (retiring end-2026); `https://api.moonshot.ai/v1`; OpenAI/Anthropic compatible; streaming/tool calls | Paid; strong Kimi models |
| **Together AI** | Free-model pages returned 404; no free tier captured | Paid | Pricing page captured; models API 401; rate-limits doc captured | Not free; skip |
| **TokenRouter** | `deepseek/deepseek-v4.1-flash-1214-free` listed at $0.0000/1M | Account [unverified] | Rate limits/free allowance not publicly documented; JS SPA blocks text extraction | [unverified] free, unproven |
| **CoreWeave** | $2 credit not documented on public pricing/docs fetched | Paid | Serverless Inference pay-per-token + OpenAI-compatible; Dedicated/CKS alternatives | [unverified] credit; paid |
| **RedPill** | No free tier | Paid | Plans from $10/mo (Lite), $40 Pro, $100 Max; TEE privacy; OpenAI-compatible | Paid; skip for free |
| **Parasail** | No free tier | Paid | Serverless per-token; OpenAI-compatible; 43+ models; Elastic 25% premium, 6,000 req/min target | Paid; skip for free |
| **Targon** | No free inference tier captured | Paid | GPU VMs/bare metal/sandboxes; docs focus on compute not free LLM API | Paid; skip for free |
| **Volcengine Ark** | No primary evidence fetched in this run | [unverified] | [unverified] — listed for completeness, needs dedicated research | **Unverified** |
| **Baidu Qianfan** | No primary evidence fetched in this run | [unverified] | [unverified] — listed for completeness, needs dedicated research | **Unverified** |
| **Tencent Hunyuan** | No direct free tier evidence fetched; appears paid in Vercel catalog (`tencent/hy4.1-flash` $0.07/$0.28 per 1M) | [unverified] | [unverified] direct; model present via Vercel | **Unverified direct** |
| **iFlytek Spark** | No primary evidence fetched in this run | [unverified] | [unverified] — listed for completeness, needs dedicated research | **Unverified** |

---

## 3. تفاصيل المزودين (Top 10 + Runner-up)

> Evidence labels: **[official]** provider docs/API/pricing/terms; **[third-party]** Artificial Analysis; **[unverified]** login-gated or not completed (signup, card, exact rate limits). All citations point into `docs/research/ai-providers/`.

### 3.1 Cloudflare Workers AI — top pick
- **Signup:** Workers Free plan; no card is stated for Workers Free, but actual signup flow not completed **[unverified]**. Some frontier models require Workers Paid or prepaid AI Gateway credits **[official]** `[cloudflare-workers-ai/pricing.txt]`.
- **Free offer + expiry:** **10,000 Neurons/day** at no charge; resets daily at 00:00 UTC (no monthly expiry) **[official]** `[cloudflare-workers-ai/pricing.txt]`, `[cloudflare-workers-ai/limits.txt]`.
- **Limits:** Text generation default **300 RPM**; paid-only models **20 RPM** standard / **50 RPM** with prepaid AI Gateway credits. `glm-4.7-flash` is **not** in the paid-only list, so it uses the 300 RPM default while consuming Neurons **[official]** `[cloudflare-workers-ai/limits.txt]`, `[cloudflare-workers-ai/pricing.txt]`.
- **Models:** `@cf/zai-org/glm-4.7-flash` (reasoning, tools, 131,072 context, 100+ languages); other options include Gemma 4 26B A4B, GPT-OSS 20B/120B, Qwen, Llama, DeepSeek R1 distill. Paid-only list includes Kimi K2.6/K2.7 Code, GLM-5.2/5.3/5.3-Flash, DeepSeek V4 Flash/Pro **[official]** `[cloudflare-workers-ai/glm47flash.txt]`, `[cloudflare-workers-ai/pricing.txt]`.
- **Streaming + tool calling:** OpenAI-compatible `/v1/chat/completions` and `/v1/embeddings`; model page documents `stream: true`, `tools`, `tool_choice`, `parallel_tool_calls`; function calling documented as beta with traditional and embedded modes **[official]** `[cloudflare-workers-ai/openai-compat.txt]`, `[cloudflare-workers-ai/function-calling.txt]`, `[cloudflare-workers-ai/glm47flash.txt]`.
- **Base URL:** `https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/v1` (also `/ai/run/@cf/...` native endpoint) **[official]** `[cloudflare-workers-ai/openai-compat.txt]`, `[cloudflare-workers-ai/glm47flash.txt]`.
- **Privacy:** Zero data retention for standard inference requests (except stateful features/storage/logging); Cloudflare does not train on Customer Content; operational metadata retained; third-party model license terms may apply **[official]** `[cloudflare-workers-ai/data-usage.txt]`.
- **Speed [third-party]:** 178 tok/s output; TTFT 8.13s reasoning / 2.08s non-reasoning (Artificial Analysis median across providers) `[artificial-analysis/glm47flash.meta]` and `docs/ai-providers.json`.

### 3.2 Requesty — top pick (with privacy caveat)
- **Signup:** Sign up at app.requesty.ai; **no credit card needed**; free models work with zero balance **[official]** `[requesty/docs.txt]`, `[requesty/free-models.txt]`.
- **Free offer + expiry:** 4 free models currently; pricing may change with changelog notice; no expiry stated **[official]** `[requesty/free-models.txt]`.
- **Limits:** New organizations **200 requests/day + 20 RPM** across all free models; paying organizations **1,000 RPD + 60 RPM**; general gateway limits in-flight requests rather than RPM for paid traffic **[official]** `[requesty/free-models.txt]`, `[requesty/limits.txt]`.
- **Models:** `nvidia/nemotron-3-ultra-550b-a55b` (1,048,576 ctx, 65,536 max out, tools), `nvidia/nemotron-3.5-lightning-30b-a3b` (1,048,576 / 65,536, tools), `google/gemma-4-31b-it` (262,144 / 8,192, vision + tools), `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` (131,072 / 20,480, tools) **[official]** `[requesty/free-models.txt]`.
- **Streaming + tool calling:** OpenAI-compatible gateway; streaming and structured outputs documented; all 4 free models list tool calling = Yes **[official]** `[requesty/docs.txt]`, `[requesty/free-models.txt]`, `[requesty/streaming.meta]`.
- **Base URL:** `https://router.requesty.ai/v1` **[official]** `[requesty/docs.txt]`.
- **Privacy:** Requesty logging off by default; org-level ZDR with hard lockdown; provider-side policies still apply. Free NVIDIA routes report `data_retention=true` (30 days) and `data_used_for_training=true`; Gemma reports 30-day retention, no training `[requesty/privacy2.txt]`, `docs/ai-providers.json`, `[requesty/models-api.txt]` (truncated catalog; free-model fields in JSON).
- **Speed [third-party]:** Nemotron 3 Ultra 143 tok/s, TTFT 3.54s; Gemma 4 31B reasoning 35 tok/s / TTFT 38.79s (non-reasoning TTFT 3.44s) `[artificial-analysis/gemma431b.meta]`, `[artificial-analysis/nemotron3ultra.meta]`.

### 3.3 Z.ai / Zhipu GLM — top pick
- **Signup:** Register/login at Z.AI Open Platform; create Standard API key; no card required to call free models per quick-start/billing docs, signup flow not completed **[unverified]** **[official docs]** `[zai/quick-start.txt]`.
- **Free offer + expiry:** `GLM-4.7-Flash`, `GLM-4.5-Flash`, `GLM-4.6V-Flash` priced **Free** for input/cached/output; no expiry stated **[official]** `[zai/search-glm47.json]` (pricing snapshot), `[zai/pricing.txt]`.
- **Limits:** Exact RPM/TPM are in the login-gated console page `https://z.ai/manage-apikey/rate-limits`; anonymous fetch yielded Page Not Found **[unverified]** `[zai/rate-limits.txt]`, `[zai/rate-limits.meta]`.
- **Models:** `glm-4.7-flash` (200K context, max output 128K per JSON summary), `glm-4.5-flash`, `glm-4.6v-flash`; paid GLM-5.4/5.3/5.3-Flash, GLM-4.7 etc. Strong GLM family; no DeepSeek/Qwen/Kimi free **[official]** `[zai/search-glm47.json]`, `[zai/quick-start.txt]`.
- **Streaming + tool calling:** Streaming via `stream: true`, SSE with `delta.content`, `delta.reasoning_content`, finish_reason/usage; Function Calling with `tools`, `tool_choice` default auto (only auto supported) and `tool_calls` response fields **[official]** `[zai/streaming.txt]`, `[zai/function-calling.txt]`.
- **Base URL:** `https://api.z.ai/api/paas/v4/` (OpenAI SDK `base_url`); endpoint `/chat/completions` **[official]** `[zai/quick-start.txt]`, `[zai/streaming.txt]`.
- **Privacy:** Terms for Business API users: User Content submitted through API used only as necessary to provide service/comply/enforce policies/prevent abuse/operate-maintain-improve; **will not train models on such User Content**, except abuse/safety/security/safety mechanisms/feedback/troubleshooting; retention only as needed (consumer terms differ and allow service improvement) **[official]** `[zai/terms.txt]`.

### 3.4 Alibaba Cloud Model Studio — runner-up
- **Signup:** Alibaba Cloud account; must complete account information before activating Model Studio (started Sept 15); Singapore region only has free quotas; free quota valid **90 days** from activation/model release/approval (whichever later); re-registering does not grant another quota **[official]** `[alibaba/free-quota.txt]`. Card requirement not stated **[unverified]**.
- **Free offer:** Typically **1M tokens per model**, independent per model (including snapshot versions); examples with free quota: `qwen4-max` ($1.5/$4.5 per 1M), `qwen3.8-max` ($2/$6), `qwen3.8-flash` ($0.15/$0.47), `deepseek-v4-pro-0813` ($1.32/$3.96 peak, $0.66/$1.98 off-peak). Models with **no** free quota include `qwen3.8-max-0902`, `qwen3-max` variants, `deepseek-v4.1-flash-1214`, `kimi-k3.1-pro`, `glm-5.4` **[official]** `[alibaba/pricing.txt]`.
- **Limits:** Account-level TPM tiers based on monthly spend; Tier 1 Singapore: `qwen4-max` 5,000,000 TPM, `qwen3.8-flash` 2,500,000, `deepseek-v4-pro-0813` 1,200,000 (5M/10M at higher tiers), `deepseek-v4.1-flash-1214` 1,200,000 fixed. Soft dynamic limits return 429/Throttling; usage aggregated across RAM users/workspaces/keys **[official]** `[alibaba/rate-limit.txt]`.
- **Models:** Qwen4-Max, Qwen3.8-Max/Flash/Omni, DeepSeek V4.1 Flash / V4 Pro, Kimi K3/K3.1 Pro, GLM-5.4/5.3, MiniMax-M2.5; third-party models currently available only in China (Beijing) region per OpenAI-compat page **[official]** `[alibaba/models.txt]`, `[alibaba/pricing.txt]`, `[alibaba/openai-compat.txt]`.
- **Streaming + tool calling:** OpenAI-compatible Chat Completions with `stream=true`, `stream_options.include_usage`, `tools` (function only), JSON Schema parameters; multi-round tool-call example documented **[official]** `[alibaba/openai-compat.txt]`, `[alibaba/tool-calling.txt]`.
- **Base URL:** `https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1` (Singapore; other regional URLs differ; API keys are region-bound) **[official]** `[alibaba/openai-compat.txt]`.
- **Privacy:** General Alibaba Cloud privacy policy fetched (transfer/retention/DPF etc.) but Model Studio training/data-use terms not resolved from fetched pages; treat as caution **[official partial]** `[alibaba/privacy3.txt]`.

### 3.5 Token Harbor
- **Signup:** Free account, **no card**, wallet starts at $0; verify email before API calls (Google/GitHub sign-in counts as verified); create Universal Key `thk_live_...` `[tokenharbor/quickstart.txt]`.
- **Free offer + expiry:** Free tier $0, rolling **7-day** free allowance; free IDs `deepseek-v4.1-flash:free` (points to DeepSeek V4.1 Flash 1214) and `mimo-v2.6-flash:free`; allowance is **percentage-only** via `/api/cli/free-tier`, no dollar/token amount published; free models never charge wallet `[tokenharbor/pricing.txt]`, `[tokenharbor/allowance.txt]`.
- **Limits:** Free accounts **60 RPM / 1,800 RPH** per account shared across keys/models; **100 RPM / 3,000 RPH per IP**; image 10 RPM/150 RPH; request size **4 MB** free (100 MB paid); no concurrency limit `[tokenharbor/rate-limits2.txt]`.
- **Models:** free DeepSeek V4.1 Flash 1214 (`deepseek-v4.1-flash:free`, **1,048,576 context / 128,000 max output**, text+image, coding agents/tool calls) and MiMo V2.6 Flash free (same context/output). Paid catalog includes Kimi K3.1 Pro, Qwen4 Max, GLM-5.4, DeepSeek V4 Pro, etc. `[tokenharbor/deepseek-free-page.txt]`, `[tokenharbor/models.txt]`.
- **Streaming + tool calling:** OpenAI-compatible `/v1/chat/completions`, `/v1/messages`, `/v1/responses`; quickstart says streamed reply; free DeepSeek page explicitly lists tool calls for coding agents `[tokenharbor/quickstart.txt]`, `[tokenharbor/rate-limits2.txt]`, `[tokenharbor/deepseek-free-page.txt]`.
- **Base URL:** `https://tokenharbor.ai/v1` `[tokenharbor/quickstart.txt]`.
- **Privacy:** Paid routes: TH says no training and no storage apart from 5-minute cache and safety excerpts, but providers process under own terms. **Free routes:** may be retained for diagnostics/safety/optimisation/product improvement; staff may read free-route conversations and use third-party AI tools; serving providers may use them under their own terms **including training**; archived shared free-route content up to 24 months; free models off/on details in privacy/terms `[tokenharbor/pricing.txt]`, `[tokenharbor/privacy.txt]`, `[tokenharbor/terms.txt]`.
- **Speed [official measurement]:** DeepSeek free page: success 99.996% of 180,330 requests; TTFT P50 1.33s / P95 2.60s; median output **137 tok/s** (2026-11-21 17:00–18:59 UTC, streamed prompts <16k) `[tokenharbor/deepseek-free-page.txt]`.

### 3.6 SiliconFlow
- **Signup:** Create account, get API key; OpenAI-SDK compatible; card requirement not stated **[unverified]** `[siliconflow/quickstart.txt]`.
- **Free offer + expiry:** **$1 in free credits**; no minimum commitments; expiry not stated **[official]** `[siliconflow/pricing.txt]`.
- **Limits:** No public numeric RPM/TPM table found in fetched pages (rate-limits URL 404); FAQ says general users should check tier limits and retry on 429 `[siliconflow/rate-limit2.txt]`, `[siliconflow/rate-limits.meta]` (404).
- **Models:** DeepSeek-V4.1-Flash-1214/1017/Flash **1,049K** context ($0.075/$0.3 for 1214; $0.15/$0.6 for 1017); DeepSeek-V4-Pro-0813 1049K; Qwen3.8-2.4T-A95B 1049K, Qwen3.8-27B 262K; GLM-5.3-Flash/GLM-5.3 1049K; Kimi-K3.1-Pro/K3 1049K, Kimi-K2.7-Code 262K **[official]** `[siliconflow/pricing.txt]`.
- **Streaming + tool calling:** Streaming via OpenAI SDK `stream=True`; tool calling documented with `tools`/`function` and supported model list (DeepSeek, Qwen, GLM) **[official]** `[siliconflow/quickstart.txt]`, `[siliconflow/function-calling.txt]`.
- **Base URL:** `https://api.siliconflow.com/v1` **[official]** `[siliconflow/quickstart.txt]`.
- **Privacy:** Privacy policy treats interaction data as business/customer data processed per instructions; no explicit "not used for training" found in fetched policy; product page advertises BYOC/isolation `[siliconflow/privacy2.txt]`, `[siliconflow/docs.txt]`.

### 3.7 Groq
- **Signup:** GroqCloud account; Free tier; card needed only for Developer upgrade (card/US bank/SEPA) `[groq/billing.txt]`; Free-tier signup card requirement [unverified].
- **Free offer + expiry:** Free plan with per-model rate limits, no credit/expiry stated **[official]** `[groq/rate-limits.txt]`.
- **Limits (Free):** `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`: **10 RPM / 100 RPD / 8K TPM / 200K TPD** each; safeguard-20b 3 RPM/2K TPM; Whisper 10 RPM, 1.8K ASH/7.2K ASD `[groq/rate-limits.txt]`.
- **Models:** GPT-OSS 120B (~500 tps, $0.33/$0.71 per 1M), GPT-OSS 20B (~1000 tps, $0.17/$0.36), Qwen3.8 27B, Llama 3.x, Whisper; 131,072 context on production text models; no DeepSeek **[official]** `[groq/models.txt]`.
- **Streaming + tool calling:** OpenAI-compatible base; tool use overview with JSON Schema tools and `tool_calls`; streaming supported `[groq/openai-compat.txt]`, `[groq/tool-use.txt]`, `[groq/models.txt]`.
- **Base URL:** `https://api.groq.com/openai/v1` **[official]** `[groq/openai-compat.txt]`.
- **Privacy:** Inference not retained by default; retention only for opted-in features (batch 30d, fine-tunes until deleted) or reliability/abuse logs up to 30 days (opt-out/ZDR available); data in US GCP buckets **[official]** `[groq/data.txt]`.

### 3.8 Cerebras
- **Signup:** Cloud Console signup; **verified payment method required** to receive $5 trial credit; API/Playground inactive if skipped **[official]** `[cerebras/rate-limits.txt]`, `[cerebras/pricing.txt]`.
- **Free offer + expiry:** One-time **$5 promotional credit**, expires **30 days** after activation; no permanent free tier **[official]** `[cerebras/pricing.txt]`, `[cerebras/rate-limits.txt]`.
- **Limits (Free Trial):** `gpt-oss-120b`: 5 RPM / 30K uncached TPM / 90K total TPM / 1M TPH / 1M TPD; `inkling-2-small`: 15 RPM / 30K uncached / 150K total / 1M TPH / 1M TPD; `qwen-3.8-27b`: 300 RPM / 150K uncached / 750K total / no hourly or daily caps; token reservation defaults ~16K output if `max_completion_tokens` omitted **[official]** `[cerebras/rate-limits.txt]`.
- **Models:** `gpt-oss-120b` (120B, 65K free/131K paid, ~3000 tok/s), `qwen-3.8-27b` (27B, 64K free/128K paid, ~1850 tok/s), `inkling-2-small` (594B total/17B active, 64K free/262K paid, ~1500 tok/s, preview until Jan 13, 2027) **[official]** `[cerebras/models.txt]`.
- **Streaming + tool calling:** OpenAI-compatible; docs navigation lists Streaming Responses, Structured Outputs, Tool Calling, OpenAI Compatibility; quickstart uses `/v1/chat/completions` `[cerebras/models.txt]`, `[cerebras/quickstart.txt]`.
- **Base URL:** `https://api.cerebras.ai/v1` **[official]** `[cerebras/quickstart.txt]`.
- **Privacy:** Not captured in fetched evidence **[unverified]**.

### 3.9 Vercel AI Gateway
- **Signup:** Vercel team account; free + paid tiers; free credits start on first AI Gateway request; purchasing credits moves team to paid tier (monthly free credit no longer applies) **[official]** `[vercel/pricing.txt]`. Card requirement for free tier not stated [unverified].
- **Free offer + expiry:** **$5/month included** AI Gateway credits; free-tier eligible models only; no expiry beyond monthly credit model **[official]** `[vercel/pricing.txt]`.
- **Limits:** Free tier rate limited per model (lower than paid); paid tier raises/removes; budgets checked before each request; 429 on rate limit `[vercel/pricing.txt]`, `[vercel/rate-limits.txt]`.
- **Models:** Free-tier eligible subset shown on filtered models page includes $0 models such as `langchain/raven-1`, `recursive/flint-v1.1`, `fish-audio/s3-pro`; main catalog spans GPT/Claude/Gemini/etc, 0% markup. Strong coding models are generally paid/per-token unless eligible **[official]** `[vercel/free-models.txt]`, `[vercel/models.txt]`.
- **Streaming + tool calling:** OpenAI Chat Completions/Responses and Anthropic Messages APIs; tool use documented in docs navigation/models docs `[vercel/models.txt]`, `[vercel/pricing.txt]`.
- **Base URL:** `https://ai-gateway.vercel.sh/v1` **[official]** `[vercel/rate-limits.txt]`.
- **Privacy:** ZDR/Audited ZDR and "Disallow Prompt Training" routing available (paid credits/Pro/Enterprise or Token Pass; free credits don't qualify for Hobby ZDR); model pages show per-model flags `[vercel/pricing.txt]`, `[vercel/free-models.txt]`.

### 3.10 NVIDIA NIM
- **Signup:** NVIDIA account via build.nvidia.com; signup flow not completed **[unverified]** `[nvidia-nim/build.txt]`, `[nvidia-nim/free.txt]`.
- **Free offer + expiry:** "Free inference with leading models"; "Free serverless APIs for development" `[nvidia-nim/build.txt]`, `[nvidia-nim/free.txt]`.
- **Limits:** Numeric rate limits are login-gated / not publicly found;rate-limits URL 404 `[nvidia-nim/rate-limits.meta]` (404) `[nvidia-nim/faq.meta]`.
- **Models:** Catalog of leading open models on build.nvidia.com (specific IDs not captured in text extracts) `[nvidia-nim/build.txt]`, `[nvidia-nim/docs.txt]`.
- **Streaming + tool calling:** NIM docs state OpenAI-compatible API endpoints; streaming/tools details not extracted **[unverified]** `[nvidia-nim/docs.txt]`.
- **Base URL:** OpenAI-compatible NIM endpoint; exact hosted URL not in fetched text **[unverified]** `[nvidia-nim/docs.txt]`.
- **Privacy:** Build terms fetched but data-training clauses not extracted `[nvidia-nim/build-terms.meta]`; treat as **[unverified]**. Owner note below.

### 3.11 Additional provider note: SambaNova
- **Signup:** Cloud account; SambaNova Cloud plans page calls the entry plan "Free" but says "Add a payment method and purchase credits to run your first requests"; Developer pay-as-you-go adds card to upgrade **[official]** `[sambanova/plans2.txt]`.
- **Free offer:** No card-free credit found in fetched evidence; credits page JS-rendered "Loading..." `[sambanova/credits.txt]`.
- **Limits:** Rate-limit docs returned 403/404; not extracted **[unverified]** `[sambanova/docs-limits.meta]`, `[sambanova/rate-limits.meta]`.
- **Models:** Pricing page lists `GLM-5.3` ($2.80/$8.80), `MiniMax-M3.1-Flash` ($0.30/$1.20), `gemma-4-31B-it` ($0.38/$1.15), `gpt-oss-120b` ($0.22/$0.59) with context not captured `[sambanova/cloud.txt]`.
- **Streaming + tools / base URL / privacy:** Docs navigation shows OpenAI compatibility and function calling, but pages not fetched **[unverified]** `[sambanova/rate-limits.txt]` (404 page nav).

---

## 4. التحقق من ملاحظات المالك (Owner-notes verification)

| Owner note | Current facts / numbers found in evidence | Honest notes |
| --- | --- | --- |
| **OpenRouter** | Free models: **20 RPM**, **50 RPD** for accounts with <$10 credits purchased; **1,000 RPD** at ≥$10 credits. Failed attempts count. No plan rate limit on paid models. Free models: 25+ free models/4 providers; 5 workspaces free; platform fee 5.5% card / 5% crypto; no training, ZDR routing on every plan [openrouter/limits.txt] `[openrouter/pricing.txt]` `[openrouter/faq.txt]`. | Confirmed from official pages. Card not required to try free models, but free caps are tight (50/day). |
| **Google AI Studio** | Free tier exists for some models; content used to improve Google products; limits are per-project dynamic/spend-based and dashboard-gated. Fetched pages are JS-rendered shells, so exact RPM/TPM were not captured. `[google-ai-studio/free.meta]` `[google-ai-studio/rate-limits.meta]` `[google-ai-studio/pricing.meta]` and `docs/ai-providers.json`. | **[unverified]** exact numeric limits; privacy is a blocker for sensitive code. |
| **CoreWeave** | **$2 credit not documented** on public pricing/docs fetched. Serverless Inference is pay-per-token and OpenAI-compatible; Dedicated is GPU-hour/node; CKS self-operated; prefix caching on hosted models `[coreweave/docs.txt]` `[coreweave/home.txt]` `[coreweave/pricing.meta]`. | Confirmed absence of $2 credit claim in public evidence; treat any $2 credit as unverified. |
| **TokenRouter** | `deepseek/deepseek-v4.1-flash-1214-free` listed at **$0.0000/1M** in JSON summary; page fetch returned title-only SPA HTML; rate limits/free allowance not publicly documented; `/api/models` returns HTML shell, not JSON `[tokenrouter/deepseek-free.meta]` `[tokenrouter/models-json.meta]` `docs/ai-providers.json`. | **[unverified]** free allowance and limits; JS-only site prevents public text verification. |
| **TokenHarbor** | Free accounts: **60 RPM, 1,800 RPH**; **100 RPM / 3,000 RPH per IP**; 4 MB request; free models `deepseek-v4.1-flash:free` and `mimo-v2.6-flash:free` (1M context, 128K output); free allowance is percentage-only via `/api/cli/free-tier`; free-route data **may be retained/read/trained by providers**; staff may read free conversations; free models off/on rules in privacy `[tokenharbor/rate-limits2.txt]` `[tokenharbor/allowance.txt]` `[tokenharbor/deepseek-free-page.txt]` `[tokenharbor/privacy.txt]` `[tokenharbor/terms.txt]`. | Confirmed. Strong DeepSeek free option but **only** if free-route privacy is acceptable; paid routes have separate terms but providers still process under own terms. |
| **NVIDIA NIM** | build.nvidia.com still advertises "Free inference with leading models" and "Free serverless APIs for development" `[nvidia-nim/build.txt]` `[nvidia-nim/free.txt]`; numeric rate limits login-gated / not publicly found `[nvidia-nim/rate-limits.meta]` (404). | Confirmed marketing claim; exact quotas and base URL remain **[unverified]** without login. |

---

## 5. وصفات الإعداد الثلاث الأولى لـ OrdoDev (Top 3 setup recipes)

### Important architecture finding
OrdoDev CLI **does not speak the OpenAI API directly**. `src/config/config.ts` supports only:
- `ORDODEV_API_BASE` environment variable (highest priority), or
- `apiBase` in `~/.ordodev/config.json` (or `$ORDODEV_HOME/config.json`), default `https://ordodev.php-hosting.workers.dev`.

There is **no provider/model override** in `config.ts`/`env.ts` (model, system prompt, tools and billing live on the Ordo server; see `docs/PROTOCOL.md`). The CLI calls:
- `POST /dev/v1/auth/device`, `POST /dev/v1/auth/token`, `GET /dev/v1/me`, `POST /dev/v1/chat` (and `/dev/v1/auth/logout`).
- `POST /dev/v1/chat` takes `{session_id, cwd, messages}` and **never sends a `tools` field or system prompt**; the server must inject the six Ordo tool schemas (`read_file`, `list_files`, `grep`, `write_file`, `edit_file`, `run_command` from `src/tools/index.ts`) and stream Ordo SSE events: `started`, optional `context`, `delta`, optional `reasoning`, `tool_calls` (`{calls:[{id,name,arguments}]}`), `usage`, `done`, `error`.
- Every authenticated call carries `Authorization: Bearer <token>` plus `X-Ordo-Device/Timestamp/Nonce/Signature` HMAC headers; the CLI needs stored device credentials from login. `ORDODEV_TOKEN` alone still requires a device ID/secret to sign requests (see `src/server/httpApiClient.ts` and `src/credentials/resolvingCredentialStore.ts`).

**Therefore each setup needs a tiny local proxy/adapter** (or one generic adapter with a provider switch) exposing the Ordo `/dev/v1/*` protocol and translating to the provider's OpenAI-compatible `/chat/completions` with streaming and tools. Minimum adapter checklist:
1. Implement `/dev/v1/auth/device` + `/dev/v1/auth/token` returning a token plus `device_id`/`device_secret` (dummy values are fine if the adapter ignores signatures), `/dev/v1/me` returning a synthetic user/balance, and `/dev/v1/chat`. Alternatively `ordo login` against the local adapter will store the credentials.
2. On `/dev/v1/chat`, prepend a system prompt, define the six Ordo tools as OpenAI `tools`, map incoming `messages` (including `role:"tool"` and assistant `tool_calls`) to OpenAI format, call provider with `stream:true`, and map chunks to Ordo events (`delta` from `delta.content`, `reasoning` from `reasoning_content`, collect tool calls then emit `tool_calls`, emit `usage` if available, `done` with `finish_reason`).
3. Use `[REDACTED]` in examples; keep provider keys in the adapter's environment only, never in the CLI config.
4. Point CLI at adapter: `export ORDODEV_API_BASE="http://127.0.0.1:8787"` (or `~/.ordodev/config.json`: `{"apiBase":"http://127.0.0.1:8787"}`), run `ordo login` (against adapter), then `ordo -p "..."` or interactive. For local daemon: ensure adapter is reachable; `ORDODEV_NO_DAEMON=1` avoids daemon path if needed.

### Recipe 1 — Cloudflare Workers AI (top pick; GLM-4.7-Flash, strong coding model)
- **Provider base URL:** `https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/ai/v1` **[official]** `[cloudflare-workers-ai/openai-compat.txt]`.
- **Model ID:** `@cf/zai-org/glm-4.7-flash` (131,072 context, reasoning, tools, 300 RPM default, ZDR) `[cloudflare-workers-ai/glm47flash.txt]`. (Other free-compatible models: `@cf/google/gemma-4-26b-a4b-it`, `@cf/openai/gpt-oss-20b`; DeepSeek/Kimi/GLM-5.x are paid-only.)
- **Adapter env:** `PROVIDER=cloudflare`, `CF_ACCOUNT_ID=...`, `CF_API_TOKEN=[REDACTED]`, `MODEL=@cf/zai-org/glm-4.7-flash`, optional `ORDODEV_MODEL` not needed (CLI has no model config; adapter chooses model).
- **Quirks:** URL path includes account ID; model IDs start with `@cf/`; use the OpenAI-compat `/chat/completions` path; set `max_completion_tokens` (not `max_tokens`) if needed; Cloudflare's 10k Neurons/day resets 00:00 UTC; handle 429/insufficient Neurons with Ordo `error` event (`rate_limited`/`provider_error`). Streaming/tool schema compatible with OpenAI chat completions.
- **Has DeepSeek?** No free DeepSeek; free pick is Z.ai GLM-4.7-Flash (strong coding family); paid plan unlocks DeepSeek/Kimi/GLM-5.x.

### Recipe 2 — Requesty (top pick; 4 free models, but no DeepSeek/Qwen/GLM/Kimi free)
- **Provider base URL:** `https://router.requesty.ai/v1` **[official]** `[requesty/docs.txt]`.
- **Free model IDs:** `nvidia/nemotron-3-ultra-550b-a55b` (1,048,576 ctx / 65,536 out, tools), `nvidia/nemotron-3.5-lightning-30b-a3b` (1,048,576 / 65,536, tools), `google/gemma-4-31b-it` (262,144 / 8,192, vision+tools), `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning` (131,072 / 20,480, tools) **[official]** `[requesty/free-models.txt]`.
- **Adapter env:** `PROVIDER=requesty`, `REQUESTY_API_KEY=[REDACTED]`, `MODEL=nvidia/nemotron-3-ultra-550b-a55b` or `google/gemma-4-31b-it`.
- **Quirks:** 200 RPD / 20 RPM new org across all free models; map 429 `Retry-After` to Ordo `error`/`rate_limited`; keep logging/ZDR settings in mind; do NOT send sensitive code to free NVIDIA routes (retention 30d + training per models API).
- **Has DeepSeek?** Free tier has only NVIDIA Nemotron and Gemma — **no DeepSeek/Qwen/GLM/Kimi free**; paid catalog has them but requires balance.

### Recipe 3 — Z.ai / Zhipu GLM (top pick; GLM coding model, limits need login)
- **Provider base URL:** `https://api.z.ai/api/paas/v4/` **[official]** `[zai/quick-start.txt]`.
- **Free model IDs:** `glm-4.7-flash` (200K context, max output 128K, streaming, tools), `glm-4.5-flash`, `glm-4.6v-flash` **[official]** `[zai/search-glm47.json]`, `[zai/quick-start.txt]`.
- **Adapter env:** `PROVIDER=zai`, `ZAI_API_KEY=[REDACTED]`, `MODEL=glm-4.7-flash`.
- **Quirks:** OpenAI SDK-compatible base URL; `tool_choice` only supports `auto` per docs `[zai/function-calling.txt]`; streaming uses SSE with `delta.reasoning_content` (map to Ordo `reasoning` event); exact RPM/TPM only visible after login `[zai/rate-limits.meta]`.
- **Has DeepSeek?** No DeepSeek/Qwen/Kimi free; free pick is Zhipu's GLM-4.7-Flash/GLM-4.5-Flash (GLM-4.7 is a strong coding-capable model family).

### Runner-up bonus — Alibaba Model Studio (if you need DeepSeek/Qwen/Kimi free)
- **Base URL:** `https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1` (Singapore; API key must be same region) `[alibaba/openai-compat.txt]`.
- **Free-quota model IDs to try:** `qwen4-max`, `qwen3.8-max`, `qwen3.8-flash`, `deepseek-v4-pro-0813` (1M tokens each, 90 days); check console for quota; avoid `deepseek-v4.1-flash-1214`/`kimi-k3.1-pro`/`glm-5.4` for free quota (none) `[alibaba/pricing.txt]`.
- **Adapter:** same OpenAI-compat adapter; enable `Free Quota Only` in console to prevent charges after expiry (`AllocationQuota.FreeTierOnly` HTTP 403) `[alibaba/free-quota.txt]`.

---

## 6. حالة التحقق (Verification status summary)

- **Provider primary evidence directories:** **44** providers (excluding `artificial-analysis` third-party benchmark dir; 45 dirs including it), `docs/ai-providers.json`, `[INDEX.md]` (291 fetch rows).
- **Reachable primary sources:** **42** provider directories reachable.
- **Not verifiable from this host:**
  - **Scaleway** — HTTP **403 Cloudflare challenge** on all fetched pages (`docs/research/ai-providers/scaleway/*.meta`).
  - **kluster** — connection failure / HTTP **000** (`docs/research/ai-providers/kluster/*.meta`).
  - Also note: **tokenharbor.com** old domain resolves to a domain-sale page (actual product is `tokenharbor.ai`); `api.tokenharbor.ai/v1/models` returned 000 while `tokenharbor.ai/v1/models` returned 401 as expected. **zai/status** endpoints returned 000 while docs/pricing were reachable.
- **Still unverified / login-gated:**
  - Exact RPM/TPM free limits: **Z.ai** (rate limits console login-gated), **SambaNova** (docs 403/404), **NVIDIA NIM** (login-gated), **Google AI Studio** (JS dashboard), **Alibaba** third-party model availability outside Beijing, **Cerebras** privacy terms not captured.
  - Signup flows and card/phone requirements for Cloudflare Workers Free, Z.ai, SiliconFlow, Vercel free credits, OVHcloud voucher, DeepSeek direct, NVIDIA, TokenRouter. Nothing was signed up for in this run.
  - Actual free-credit grants: CoreWeave $2 credit not documented; TokenRouter $0 model and free allowance undocumented; TokenHarbor free allowance percentage-only; Alibaba some models "None"/"No free quota"; AI/ML API free tier paused.
  - Privacy/data-training terms: Alibaba Model Studio training terms not resolved; SiliconFlow no explicit no-train clause captured; Cerebras/SambaNova/Novita/Nebius/Hyperbolic privacy pages not all fetched; TokenRouter SPA-only.
- **Not in evidence set (no primary fetch):** Volcengine Ark, Baidu Qianfan, Tencent Hunyuan direct, iFlytek Spark — listed as **[unverified]** for follow-up.
- **Re-check checklist before relying on any provider:**
  1. Re-fetch official pricing/free-quota page and confirm model is still free (`$0` in/out) and not paid-only.
  2. Check current rate limits/RPD in console (login required for Z.ai, NVIDIA, Google AI Studio, SambaNova, TokenHarbor allowance).
  3. Confirm signup path: card required? phone? region restrictions? email verification?
  4. Confirm data policy for **free** routes specifically (Requesty NVIDIA, TokenHarbor free, Z.ai API vs consumer, Alibaba Model Studio).
  5. Verify context window and tool-calling support for the exact model ID; test streaming + tool call through adapter.
  6. Verify free-credit expiry/auto-charge (Alibaba 90 days + Free Quota Only, Cerebras 30 days, Azure/AWS/Oracle trial windows, OVHcloud 1 month).
  7. For Chinese providers (Volcengine/Baidu/Tencent/iFlytek) do dedicated official-source research before ranking.
