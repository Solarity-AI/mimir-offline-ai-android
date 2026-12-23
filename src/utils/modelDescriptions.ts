import type {Translations} from '../locales/types';

type Descriptions = Translations['models']['descriptions'];

// A repository can offer several different files. Attach copy to the exact
// bytes, independently of the evidence used to publish verified downloads.
const sources: Record<
  string,
  {
    key: keyof Descriptions;
    displayName: string;
    cardUrl: string;
  }
> = {
  b22df65673b54ed326f18f74826d76f3b65dadc237ffd6306cd52be04544827d: {
    key: 'small-01',
    displayName: 'LFM3 1.7B Uncensored',
    cardUrl: 'https://huggingface.co/AtomicChat/LFM3-1.7B-Uncensored-GGUF',
  },
  be3ccca13a9d1bc8b67165ea80bd103cd6151a37ad131183cc7ca388f78d9517: {
    key: 'small-02',
    displayName: 'Qwen3.5 2B Aggressive',
    cardUrl:
      'https://huggingface.co/HauhauCS/Qwen3.5-2B-Uncensored-HauhauCS-Aggressive',
  },
  dee99767336c7dd5a34a2c7de61053948ab530520d30f9dfdc856476106a5c56: {
    key: 'small-03',
    displayName: 'Aurum 2B',
    cardUrl: 'https://huggingface.co/2Beyes/Aurum-2B-Uncensored-GGUF',
  },
  aa25eea787afe56a097268f7ed3460cb623e1901d2e89cd2b654cabb42f80636: {
    key: 'small-04',
    displayName: 'Huihui Qwen3.5 2B',
    cardUrl:
      'https://huggingface.co/mradermacher/Huihui-Qwen3.5-2B-abliterated-GGUF',
  },
  b145feb7fcc28fd0b4d0c2ef10a0f9ba4cbde17920ef2eb717afc8e8c6209e25: {
    key: 'small-05',
    displayName: 'LFM3 1.7B Heretic',
    cardUrl:
      'https://huggingface.co/Vortecks/LFM3-1.7B-Heretic-Abliterated-GGUF',
  },
  '61713f6d29b507f0ddd2ed989683e3a5e997b920b0c4901ee8f332321d4b0cc9': {
    key: 'small-06',
    displayName: 'Qwen3.8 2B Uncensored',
    cardUrl: 'https://huggingface.co/atakhadivi/Qwen3.8-2B-Uncensored-GGUF',
  },
  a72d017eada50fd04fd39290ca86f5c1189ff8eac60f6cab41b5b0eb38199945: {
    key: 'small-07',
    displayName: 'Qwen3.8 2B Distill',
    cardUrl:
      'https://huggingface.co/mradermacher/Qwen3.8-2B-Distill-heretic-i1-GGUF',
  },
  '54e2a3903cbd0ff264b770f29ac59c1fc547d2865db2b42e4e3ef36700767946': {
    key: 'small-08',
    displayName: 'Huihui Qwen3.5 0.8B',
    cardUrl:
      'https://huggingface.co/mradermacher/Huihui-Qwen3.5-0.8B-abliterated-GGUF',
  },
  '87f9f8b0196102e890aa1c1ad808101b986378e166c1caf27e41a558a629be7e': {
    key: 'small-09',
    displayName: 'Luciole 1B',
    cardUrl:
      'https://huggingface.co/NuclearDorfus/Luciole-1B-Instruct-1.1-Heretic-GGUF',
  },
  df45f27b1fc67f0b3f69340f5661df25d6f010298856e52240fb8374840d9c97: {
    key: 'small-10',
    displayName: 'MiniCPM-V 4.7 1B',
    cardUrl: 'https://huggingface.co/saidutta69/MiniCPM-V-4.7-1B-heretic',
  },
  '79e28ecacf84e75b6056cf4059636d435aa9eb67795780f7b7dbc7d32a962741': {
    key: 'medium-01',
    displayName: 'Qwen3.5 4B Aggressive',
    cardUrl:
      'https://huggingface.co/HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive',
  },
  '1f4fc7260a536f3fbbb9bf23fe85f6fe7e544b7a858bedb6fc7f7000e7622b81': {
    key: 'medium-02',
    displayName: 'DeepSeek Qwen 4B',
    cardUrl:
      'https://huggingface.co/mradermacher/DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic-GGUF',
  },
  '423f10b6ec2d99c3378143d7cd3b80eb4887b3ed92103103ac59173b404f4f7c': {
    key: 'medium-03',
    displayName: 'Huihui Qwen3.5 4B',
    cardUrl:
      'https://huggingface.co/mradermacher/Huihui-Qwen3.5-4B-abliterated-GGUF',
  },
  aa866c1e514468f3d0f33971679d63c11b7c9c47acddd1cc5785fc467e52c21d: {
    key: 'medium-04',
    displayName: 'Gemma 4 E2B Aggressive',
    cardUrl:
      'https://huggingface.co/HauhauCS/Gemma-4-E2B-Uncensored-HauhauCS-Aggressive',
  },
  b458a896b652de933a587a660c21a4b2516f936934db328ae44bbad7a4518ac5: {
    key: 'medium-05',
    displayName: 'Gemma 4 E2B Heretic',
    cardUrl:
      'https://huggingface.co/llmfan46/gemma-4-E2B-it-ultra-uncensored-heretic-GGUF',
  },
  '6fc01953c2c13b111fb5efabf2b7c94e916a42c8ad8f28f005378035b6fc28c3': {
    key: 'medium-06',
    displayName: 'Spark X2.6 4B',
    cardUrl: 'https://huggingface.co/SC117/Spark-X2.6-4B-abliterated-FIT-GGUF',
  },
  d93feb61a851c3eea675afb17f87277c8d84891ac25c2fd90c5d74721f0464b4: {
    key: 'medium-07',
    displayName: 'Nanbeige 4.3 3B',
    cardUrl: 'https://huggingface.co/barozp/Nanbeige4.3-3B-Uncensored-GGUF',
  },
  '0900451ccd4f0a65bf0e8d3f2c224eff02ae9c961cb064de8b87e8a2118af3c2': {
    key: 'medium-08',
    displayName: 'NeoHorse 4B',
    cardUrl:
      'https://huggingface.co/huihui-ai/Huihui-NeoHorse-1-4B-abliterated-GGUF',
  },
  '2c4cc2a8e5f83b7f9fd480d33451dc502de211a57ba966929b464a3443468dbf': {
    key: 'medium-09',
    displayName: 'MiniCPM5 2B',
    cardUrl:
      'https://huggingface.co/Abiray/MiniCPM5-2B-heretic-abliterated-GGUF',
  },
  a7ef3fb12b7d5b7589b169cf0699d529c318a5b2e2fb9712d0a3818e528e83f2: {
    key: 'medium-10',
    displayName: 'Nemotron 3 Nano 4B',
    cardUrl:
      'https://huggingface.co/HauhauCS/Nemotron3-Nano-4B-Uncensored-HauhauCS-Aggressive',
  },
  ee180b66bc2dcd49f41e0d3c991d2eaab3078d651d97595852d16ae6d9af3c9e: {
    key: 'large-01',
    displayName: 'Ornith 1.5 9B',
    cardUrl:
      'https://huggingface.co/mradermacher/Ornith-1.5-9B-uncensored-GGUF',
  },
  '2ca636d9e81d3d23ca9b60c234fe185d30ec082eeba69ce770fdb0c76559a4f5': {
    key: 'large-02',
    displayName: 'Qwen3.5 9B Aggressive',
    cardUrl:
      'https://huggingface.co/HauhauCS/Qwen3.5-9B-Uncensored-HauhauCS-Aggressive',
  },
  b4363b5710a29a03cab49bc10df92ca688f891eba1a63cae912e4d96f3fd7a65: {
    key: 'large-03',
    displayName: 'DeepSeek Qwen 9B',
    cardUrl:
      'https://huggingface.co/mradermacher/DeepSeek-V4-Pro-Qwen3.5-9B-UNCENSORED-heretic-GGUF',
  },
  d0027dd3a9128d9323e9f282c8bf010a8526c46477584535991dc1a869b56e96: {
    key: 'large-04',
    displayName: 'Gemma 4 E4B Aggressive',
    cardUrl:
      'https://huggingface.co/HauhauCS/Gemma-4-E4B-Uncensored-HauhauCS-Aggressive',
  },
  f9dbbe3bdf396f65aec4e801516a1b868a510d96225417a8aa06763e3c5b97dc: {
    key: 'large-05',
    displayName: 'Gemma 4 E4B Heretic',
    cardUrl:
      'https://huggingface.co/llmfan46/gemma-4-E4B-it-ultra-uncensored-heretic-GGUF',
  },
  ea1858ef4dc4b648b8dbb44612962a0333e945060dd0545ac0f28d7c4416e4b3: {
    key: 'large-06',
    displayName: 'Huihui Qwen3.5 9B',
    cardUrl:
      'https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF',
  },
  '88ce99bb696fbc921edc4f995c4beb12a66bf94319d00bfd5f44265d02fa6dfb': {
    key: 'large-07',
    displayName: 'Ornith 1.5 9B Obliterated',
    cardUrl: 'https://huggingface.co/OBLITERATUS/Ornith-1.5-9B-OBLITERATED',
  },
  '7bda572597874a743ed26fbfbc0f9e75a782c5d1489115cc13032eb0812d4e23': {
    key: 'large-08',
    displayName: 'Qwen3.8 9B Distill',
    cardUrl:
      'https://huggingface.co/mradermacher/Qwen3.8-9B-Distill-uncensored-heretic-GGUF',
  },
  '11d81ce53c9f1003e9332652d7be00b7f343bbb4345aafeba450ec1beb2d6dd5': {
    key: 'large-09',
    displayName: 'Qwythos 9B',
    cardUrl:
      'https://huggingface.co/huihui-ai/Huihui-Qwythos-9B-Claude-Mythos-5-1M-abliterated-GGUF',
  },
  '6f31c73b2fcac7464045f99a42dad707fe999e3691ca205fe4875358d14f0779': {
    key: 'large-10',
    displayName: 'Nemotron 3.5 Bolt E4B',
    cardUrl:
      'https://huggingface.co/AtomicChat/NVIDIA-Nemotron-3.5-Bolt-E4B-Uncensored-GGUF',
  },
  '6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e': {
    key: 'c-small-01',
    displayName: 'Qwen2.5 1.5B Instruct',
    cardUrl: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF',
  },
  '626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d': {
    key: 'c-medium-01',
    displayName: 'Qwen2.5 3B Instruct',
    cardUrl: 'https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF',
  },
  a96b16179dc6cc9afdf0cf7a96a80c199cbd00b9be207c3465be21cb721cca5e: {
    key: 'c-large-01',
    displayName: 'Qwen2.5 7B Instruct',
    cardUrl: 'https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF',
  },
  '7bbd90384d3deffe4c646ec9643b212802d32d4ce417c90a1ec9282100650062': {
    key: 'c-small-02',
    displayName: 'LFM2.5 230M',
    cardUrl: 'https://huggingface.co/LiquidAI/LFM2.5-230M-GGUF',
  },
  '8ccc5cd1f1b3602548715ae25a66ed73fd5dc68a210412eea643eb20eb75a135': {
    key: 'c-small-03',
    displayName: 'Gemma 3 1B',
    cardUrl: 'https://huggingface.co/ggml-org/gemma-3-1b-it-GGUF',
  },
  d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5: {
    key: 'c-small-04',
    displayName: 'Qwen3 1.7B',
    cardUrl: 'https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF',
  },
  dc5f44fcf1fa496ee7ad725982c0c8c553a4de00259b53af84c4b89fb0c06699: {
    key: 'c-small-05',
    displayName: 'Hy-MT2 1.8B',
    cardUrl: 'https://huggingface.co/tencent/Hy-MT2-1.8B-GGUF',
  },
  bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517: {
    key: 'c-small-06',
    displayName: 'Qwen3.5 0.8B',
    cardUrl: 'https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF',
  },
  f18f594747e5317ab490cff9c06339c9cfb89acbe2f02ebc48a4e167bc23576d: {
    key: 'c-small-07',
    displayName: 'OpenBMB MiniCPM-V 4.7 1B',
    cardUrl: 'https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf',
  },
  '0cf76814555b8665149075b74ab6b5c1d428ea1d3d01c1918c12012e8d7c9f58': {
    key: 'c-small-08',
    displayName: 'SmolVLM2 2.2B',
    cardUrl: 'https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF',
  },
  '991fec0d553b78b9ecac53f87fa6081eaabcbcf6a0a32b5db6e67ef3da48b869': {
    key: 'c-small-09',
    displayName: 'Qwen3-VL 2B Thinking',
    cardUrl: 'https://huggingface.co/Qwen/Qwen3-VL-2B-Thinking-GGUF',
  },
  aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223: {
    key: 'c-small-10',
    displayName: 'Qwen3.5 2B',
    cardUrl: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF',
  },
  ec2d5801640099e97d8d7e8003ad4d81f336e757811f03a26173dddf386602fd: {
    key: 'c-medium-02',
    displayName: 'OpenBMB MiniCPM5 2B',
    cardUrl: 'https://huggingface.co/openbmb/MiniCPM5-2B-GGUF',
  },
  '02a8b7e17487d326e46d68ce0ba24211e1b80a14c4cd0597fa73c1cd697f52ed': {
    key: 'c-medium-03',
    displayName: 'LFM2.5 2.6B',
    cardUrl: 'https://huggingface.co/LiquidAI/LFM2.5-2.6B-GGUF',
  },
  '8334b850b7bd46238c16b0c550df2138f0889bf433809008cc17a8b05761863e': {
    key: 'c-medium-04',
    displayName: 'SmolLM3 3B',
    cardUrl: 'https://huggingface.co/ggml-org/SmolLM3-3B-GGUF',
  },
  '6c1a2b41161032677be168d354123594c0e6e67d2b9227c84f296ad037c728ff': {
    key: 'c-medium-05',
    displayName: 'Llama 3.2 3B Instruct',
    cardUrl: 'https://huggingface.co/bartowski/Llama-3.2-3B-Instruct-GGUF',
  },
  '662b0626cd58f443baea23559b469df6576a81d349649c59413b36a9fb32eb29': {
    key: 'c-medium-06',
    displayName: 'Granite 4.1 3B',
    cardUrl: 'https://huggingface.co/ibm-granite/granite-4.1-3b-GGUF',
  },
  ce8becd58f350d8ae0ec3bbb201ab36f750ffab17ab6238f39292d12ab68ea06: {
    key: 'c-medium-07',
    displayName: 'Phi-4 Mini Reasoning',
    cardUrl:
      'https://huggingface.co/bartowski/microsoft_Phi-4-mini-reasoning-GGUF',
  },
  ddd52e18200baab281c5c46f70d544ce4d4fe4846eab1608f2fff48a64554212: {
    key: 'c-medium-08',
    displayName: 'Qwen3 4B Thinking',
    cardUrl: 'https://huggingface.co/unsloth/Qwen3-4B-Thinking-2507-GGUF',
  },
  '2436cf4bbac9a16e5dfc7799a140e583c2bc15958f4b24a391f8a8b10ecb8884': {
    key: 'c-medium-09',
    displayName: 'LFM2.5-VL 3B',
    cardUrl: 'https://huggingface.co/LiquidAI/LFM2.5-VL-3B-GGUF',
  },
  '9ed150d4367e68df0ac8e1540f6ddc65b42d0ee26378329d1ecbca60f93fc5f8': {
    key: 'c-medium-10',
    displayName: 'Ministral 3 3B',
    cardUrl:
      'https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512-GGUF',
  },
  '882e8d2db44dc554fb0ea5077cb7e4bc49e7342a1f0da57901c0802ea21a0863': {
    key: 'c-medium-11',
    displayName: 'Gemma 3 4B',
    cardUrl: 'https://huggingface.co/ggml-org/gemma-3-4b-it-GGUF',
  },
  '66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a': {
    key: 'c-medium-12',
    displayName: 'Qwen3-VL 4B Instruct',
    cardUrl: 'https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF',
  },
  '217002fa8008ef4fc6d548353a3aebef055a96e6ff8e0e2c0953ef8254a89c14': {
    key: 'c-medium-13',
    displayName: 'Qwen3.5 4B',
    cardUrl: 'https://huggingface.co/ggml-org/Qwen3.5-4B-GGUF',
  },
  '4705be8ec22ca23d12632f4b4a3691faa95917d90a06d3cf3c3ec0e91958f1a8': {
    key: 'c-medium-14',
    displayName: 'Voxtral Mini 3B',
    cardUrl: 'https://huggingface.co/ggml-org/Voxtral-Mini-3B-2507-GGUF',
  },
  fa401b55b07ee70a54c6dae3903c783a6e65064312529ea57175cb5f8dec6634: {
    key: 'c-medium-15',
    displayName: 'Gemma 4 E2B',
    cardUrl: 'https://huggingface.co/google/gemma-4-E2B-it-qat-q4_0-gguf',
  },
  '79dde517866cfbb5c00230b530de17910fc7fc78f8827554d0e14281ce5faf03': {
    key: 'c-medium-16',
    displayName: 'Gemma 4 E4B Mobile',
    cardUrl: 'https://huggingface.co/unsloth/gemma-4-E4B-it-qat-mobile-GGUF',
  },
  '59118f661eaacb93d204723d76355b53347f0940b508c11412f6290fd49158d4': {
    key: 'c-medium-17',
    displayName: 'LFM3 Omni 2B',
    cardUrl: 'https://huggingface.co/LiquidAI/LFM3-Omni-2B-GGUF',
  },
  '5a38b08c441ae1adbafb1d2b8a7167e0d48734d83af68b268cefea1eec553dcd': {
    key: 'c-large-02',
    displayName: 'Granite 4.0 H Tiny',
    cardUrl: 'https://huggingface.co/ibm-granite/granite-4.0-h-tiny-GGUF',
  },
  d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785: {
    key: 'c-large-03',
    displayName: 'Qwen3 8B',
    cardUrl: 'https://huggingface.co/Qwen/Qwen3-8B-GGUF',
  },
  '5f0f982d11bc1408783d13e4440b06e6c1e989024ac26f9a2999cb4c496bedcc': {
    key: 'c-large-04',
    displayName: 'NVIDIA Nemotron 3.5 Bolt E4B',
    cardUrl:
      'https://huggingface.co/bartowski/NVIDIA-Nemotron-3.5-Bolt-E4B-GGUF',
  },
  '4923ec14f06b968b74d663e5949867d2d9c3bf13a20b8be1a9f9af39989b2bb0': {
    key: 'c-large-05',
    displayName: 'LFM2.5 8B A1B',
    cardUrl: 'https://huggingface.co/LiquidAI/LFM2.5-8B-A1B-GGUF',
  },
  ed902ac9eb6adce5a90c6a08c8ea201b50e23fdc5976d1cd0362006afac5309e: {
    key: 'c-large-06',
    displayName: 'Granite 4.1 8B',
    cardUrl: 'https://huggingface.co/ibm-granite/granite-4.1-8b-GGUF',
  },
  '5720d1f671b4996481274fffe01868c3c36e87c135cc8538471cc7bd6087b106': {
    key: 'c-large-07',
    displayName: 'Ornith 1.0 9B',
    cardUrl: 'https://huggingface.co/ornith-ai/Ornith-1.0-9B-GGUF',
  },
  '67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2': {
    key: 'c-large-08',
    displayName: 'Qwen3-VL 8B Instruct',
    cardUrl: 'https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF',
  },
  '33e7a72cf5e6e2cfc2f2847075acc013d68bba023e35310cef86b5cf8fdca761': {
    key: 'c-large-09',
    displayName: 'Ministral 3 8B',
    cardUrl:
      'https://huggingface.co/mistralai/Ministral-3-8B-Instruct-2512-GGUF',
  },
  '03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8': {
    key: 'c-large-10',
    displayName: 'Qwen3.5 9B',
    cardUrl: 'https://huggingface.co/unsloth/Qwen3.5-9B-GGUF',
  },
  '676c35070db6dbe52f93e9c864ee0fba4eddea94b9c875d9cb10daff453fbaee': {
    key: 'c-large-11',
    displayName: 'Gemma 4 E4B',
    cardUrl: 'https://huggingface.co/google/gemma-4-E4B-it-qat-q4_0-gguf',
  },
  dd1faa93f7ad4c163101340870d38a33d16d1006701290d96fc515fe5341da6f: {
    key: 'c-large-12',
    displayName: 'MedGemma 2 E4B',
    cardUrl: 'https://huggingface.co/ggml-org/medgemma-2-E4B-it-GGUF',
  },
};

// The key is the entry's id in the catalog file. Censored ids start with "c-".
export const isUncensoredCandidate = (sha256: string) => {
  const key = sources[sha256]?.key;
  return Boolean(key) && !key.startsWith('c-');
};

export function candidateDetails(sha256: string, descriptions: Descriptions) {
  const source = sources[sha256];
  if (!source?.key) {
    return undefined;
  }
  const {key, displayName, cardUrl} = source;
  return {displayName, cardUrl, description: descriptions[key]};
}
