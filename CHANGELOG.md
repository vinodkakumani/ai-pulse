# Changelog

## [1.2.0](https://github.com/vinodkakumani/ai-pulse/compare/v1.1.0...v1.2.0) (2026-12-13)


### Features

* **core:** LLM gateway with streaming, JSON Schema validation and one retry; AI Pulse ranks through it ([033fecc](https://github.com/vinodkakumani/ai-pulse/commit/033fecc718dfd23bb3207feadcb0e72e960b05e7))
* **tender-scout:** confidence + requirements_source; cap bid confidence/score when requirements or value aren't on the page ([29b160a](https://github.com/vinodkakumani/ai-pulse/commit/29b160adfa09daed061438156fee1fca3192d920))
* **tender-scout:** side-panel extension, baseline benchmark harness and e2e test ([ac0ab1a](https://github.com/vinodkakumani/ai-pulse/commit/ac0ab1aaedfdf63a4b22fbdcb483b2070c53439d))


### Bug Fixes

* **bench:** count item-level IT CPVs, default to a 60-day window, pin the benchmark date to collection day ([37b09fc](https://github.com/vinodkakumani/ai-pulse/commit/37b09fc1476e5cb351b7720d16ae1bb055ec1885))
* **bench:** drop marketing CPV 79342 from the IT set; count mobile telecoms 64212 ([46a8fe9](https://github.com/vinodkakumani/ai-pulse/commit/46a8fe9d239c2256822736d6db891b69c170e890))
* **bench:** never scrub notice ids (phone regex ate them); main-CPV-only IT; cache raw API pages; --refresh existing tasks ([5e390b7](https://github.com/vinodkakumani/ai-pulse/commit/5e390b738f4b976d8efbed13c44210c6388d585a))
* **bench:** page the FTS API in 6h windows (50-release cap); strip contact details before saving ([7bed7e1](https://github.com/vinodkakumani/ai-pulse/commit/7bed7e15eb7e760f75b07c7390382492b6028681))
* **bench:** render notice text from OCDS releases (FTS notice pages return 403 to scripts) ([543ce38](https://github.com/vinodkakumani/ai-pulse/commit/543ce38166fbf5fab0722c0bf118134eac23f8e9))
* **tender-scout:** clear 'close and reopen the panel' message when tab access has lapsed ([9bc7d12](https://github.com/vinodkakumani/ai-pulse/commit/9bc7d124d32059569d966badfd46b4ac601f6349))
* **tender-scout:** read Find a Tender / Contracts Finder pages without activeTab; ask once for https pages elsewhere ([fcb2319](https://github.com/vinodkakumani/ai-pulse/commit/fcb23199eaadacf1fd5bf3d1a62683a75325cdc8))
* **tender:** hidden value/requirements lower score and confidence, not the verdict (Vinod's call) ([5df905c](https://github.com/vinodkakumani/ai-pulse/commit/5df905ce2a892ab084f89e9c964c4bfea3f504e7))
* **tender:** state the confidence/score cap in the prompt and schema so the first attempt passes ([da82cb2](https://github.com/vinodkakumani/ai-pulse/commit/da82cb22a7a2d3775e392d2130001b785475b58d))
* **worker:** turn off per-request invocation logs ([9670227](https://github.com/vinodkakumani/ai-pulse/commit/9670227eb0bae3d7b574aab857f1cb7d24918e5f))

## [1.1.0](https://github.com/vinodkakumani/ai-pulse/compare/v1.0.1...v1.1.0) (2026-12-13)


### Features

* add a Papers tab with the day's top research papers ([f9c0170](https://github.com/vinodkakumani/ai-pulse/commit/f9c0170af61c8575d309b06a57631c7a5ea55db9))
* build twice a day and cut per-build CPU ([18ae7f0](https://github.com/vinodkakumani/ai-pulse/commit/18ae7f0d773829ac6ebdbe5eebd09e6f15f6d39d))
* point the extension at the deployed digest Worker ([481ad95](https://github.com/vinodkakumani/ai-pulse/commit/481ad95059b1c39ced0258c448e39978393cf49a))
* shared digest server on a Cloudflare Worker cron ([3bb79cd](https://github.com/vinodkakumani/ai-pulse/commit/3bb79cd339160e6f41f39d71e3b615c3cb96e8a8))
* shared digest server on a Cloudflare Worker cron ([8ffab0f](https://github.com/vinodkakumani/ai-pulse/commit/8ffab0fc72565d6dc986e95c3d81119052c34d83))


### Bug Fixes

* refresh the digest after an update changes its shape ([fa2ff63](https://github.com/vinodkakumani/ai-pulse/commit/fa2ff63d899907bac581de6996323f0e5c7063f2))

## [1.0.1](https://github.com/vinodkakumani/ai-pulse/compare/v1.0.0...v1.0.1) (2026-12-06)


### Bug Fixes

* **hn:** drop ambiguous 'cursor' keyword from the AI title filter ([ee82bec](https://github.com/vinodkakumani/ai-pulse/commit/ee82bec061f75a484f1eb497a5ff9620c3e7a079))
