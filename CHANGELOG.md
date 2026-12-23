# Changelog

## [1.4.0](https://github.com/vinodkakumani/ai-pulse/compare/v1.3.0...v1.4.0) (2026-12-23)


### Features

* **gateway:** DeepSeek adapter for the benchmark and as a backup model ([#16](https://github.com/vinodkakumani/ai-pulse/issues/16)) ([a21093b](https://github.com/vinodkakumani/ai-pulse/commit/a21093b731fa4976feb8cc45a1f1c3db21b3b923))
* **worker:** rank with DeepSeek when every Gemini model fails ([6aae5c2](https://github.com/vinodkakumani/ai-pulse/commit/6aae5c202470c83078d3626b0c02abf0c8d340eb))
* **worker:** rank with DeepSeek when every Gemini model fails ([7810fee](https://github.com/vinodkakumani/ai-pulse/commit/7810fee5a81744ad5e924a31a802b14906b3806b))


### Bug Fixes

* **worker:** make Gemini 3.5 Flash-Lite the main model ([9f998d2](https://github.com/vinodkakumani/ai-pulse/commit/9f998d2b599cb1b960e0d2721fa8fddf50b4e2da))
* **worker:** make Gemini 3.5 Flash-Lite the main model ([9c1fd20](https://github.com/vinodkakumani/ai-pulse/commit/9c1fd2041fbea8fda461c36c8c2a6353529fe10a))

## [1.3.0](https://github.com/vinodkakumani/ai-pulse/compare/v1.2.0...v1.3.0) (2026-12-23)


### Features

* retry failed Gemini rankings on the server, per tab ([d204f3b](https://github.com/vinodkakumani/ai-pulse/commit/d204f3bb14a970603e527819f150f325b51800a3))
* retry failed Gemini rankings on the server, per tab ([42f00c1](https://github.com/vinodkakumani/ai-pulse/commit/42f00c1b25799fbbe406896072c63e344047daab))
* try backup Gemini models when the main one is overloaded ([0f5e612](https://github.com/vinodkakumani/ai-pulse/commit/0f5e612e7cd891a0336d36a0d29bf9b722c69d44))
* try backup Gemini models when the main one is overloaded ([1b1b836](https://github.com/vinodkakumani/ai-pulse/commit/1b1b836eb1eabca9ef02b7b4739dcd9f1f9f7d30))

## [1.2.0](https://github.com/vinodkakumani/ai-pulse/compare/v1.1.0...v1.2.0) (2026-12-22)


### Features

* **core:** LLM gateway with streaming, JSON Schema validation and one retry; AI Pulse ranks through it ([033fecc](https://github.com/vinodkakumani/ai-pulse/commit/033fecc718dfd23bb3207feadcb0e72e960b05e7))
* **tender-scout:** confidence + requirements_source; cap bid confidence/score when requirements or value aren't on the page ([29b160a](https://github.com/vinodkakumani/ai-pulse/commit/29b160adfa09daed061438156fee1fca3192d920))
* **tender-scout:** side-panel extension, baseline benchmark harness and e2e test ([ac0ab1a](https://github.com/vinodkakumani/ai-pulse/commit/ac0ab1aaedfdf63a4b22fbdcb483b2070c53439d))


### Bug Fixes

* **bench:** never scrub notice ids (phone regex ate them); main-CPV-only IT; cache raw API pages; --refresh existing tasks ([5e390b7](https://github.com/vinodkakumani/ai-pulse/commit/5e390b738f4b976d8efbed13c44210c6388d585a))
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
