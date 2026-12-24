/**
 * Pinned transcription runtime for the whisper helper.
 *
 * The helper installs faster-whisper (which wraps CTranslate2) into the app
 * data dir and downloads the model weights on first transcription, exactly
 * like the RVC helper installs its engine. Both versions are pinned so the
 * word-level segment shape and the model layout stay stable across installs.
 * The model weights themselves are not versioned here: faster-whisper pulls
 * them from Hugging Face into the `--download-root` folder the client names.
 *
 * On first transcription need the app provisions a self-contained CPython
 * from python-build-standalone (the same release family as the RVC pins) and
 * the full wheel set below into `<userData>/whisper/`, then runs the helper on
 * that interpreter. Every file is downloaded and sha256-verified before use;
 * pip installs from the local wheel directory only, never from an index.
 *
 * Provenance: the CPython archives are python-build-standalone release
 * 20261211 and their digests were re-checked by downloading all three on
 * 2026-12-22. The wheel set was resolved with `pip download` for each target
 * (CPython 3.12, cp312/abi3) on 2026-12-22. Each wheel URL and sha256 is
 * PyPI's published per-file digest, cross-checked against the local download;
 * bytes are the published file size. See RUN-REPORT.md for the commands.
 * faster-whisper 1.1.1 imports `requests` from `utils.py` without declaring it
 * as a dependency, so `requests` and its transitive wheels (certifi,
 * charset-normalizer, idna, urllib3) are resolved and pinned explicitly; a
 * real install smoke test caught the omission.
 *
 * The macOS set targets macOS 11.0 arm64 (the first Apple Silicon release).
 * onnxruntime 1.19.2 is pinned there because it is the newest release that
 * still publishes a macOS 11-compatible universal2 wheel, so macOS 11-13
 * Macs are not left behind; the Linux and Windows sets use onnxruntime
 * 1.32.0.
 *
 * PyAV is pinned to 12.3.0 on every platform. faster-whisper 1.1.1 calls
 * `av.open(..., metadata_errors="ignore")`; PyAV dropped that keyword in 14,
 * so the 19.1.0 / 14.1.0 pins made every transcription fail with
 * `TypeError: open() got an unexpected keyword argument 'metadata_errors'`.
 * 12.3.0 still publishes the macOS 11 arm64 wheel, so the macOS floor is
 * unchanged. Do not raise this pin without checking faster-whisper's call
 * site (issue #464).
 */

export const FASTER_WHISPER_VERSION = "1.1.1";
export const CTRANSLATE2_VERSION = "4.5.0";
export const PYAV_VERSION = "12.3.0";

export type WhisperModelName = "small" | "base";

export const WHISPER_MODEL_NAMES: readonly WhisperModelName[] = ["small", "base"];

export function isWhisperModel(value: unknown): value is WhisperModelName {
  return value === "small" || value === "base";
}

export const WHISPER_PYTHON_VERSION = "3.12.16";
export const WHISPER_PYTHON_RELEASE = "20261211";

export type WhisperPlatformKey = "linux-x64" | "win-x64" | "mac-arm64";

export interface WhisperFilePin {
  label: string;
  url: string;
  sha256: string;
  bytes: number;
}

export interface WhisperPlatformPins {
  python: WhisperFilePin;
  /** Every wheel needed to install faster-whisper offline. */
  wheels: readonly WhisperFilePin[];
}

const PBS = "https://github.com/astral-sh/python-build-standalone/releases/download/20261211";
const PYPI = "https://files.pythonhosted.org/packages";

const PYTHON: Record<WhisperPlatformKey, WhisperFilePin> = {
  "linux-x64": {
    label: "Python 3.12.16",
    url: `${PBS}/cpython-3.12.16%2B20261211-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz`,
    sha256: "cd332a11067f6b347839bc5f88a350b0bc00437a1e1db7629d66e03a7d4fba56",
    bytes: 31012386,
  },
  "win-x64": {
    label: "Python 3.12.16",
    url: `${PBS}/cpython-3.12.16%2B20261211-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`,
    sha256: "7e10570ab4d0c7b21560f86ddf8b2214f4192a9ec4428c57b8250adab68755cd",
    bytes: 22405108,
  },
  "mac-arm64": {
    label: "Python 3.12.16",
    url: `${PBS}/cpython-3.12.16%2B20261211-aarch64-apple-darwin-install_only_stripped.tar.gz`,
    sha256: "3bd0bed8be496ce15ab7cd4e6d0426a43d72c238c3e101a618f078b8204ce937",
    bytes: 22738866,
  },
};

// Pure-Python wheels are byte-identical on every target. They are written
// once here and spread into each platform's wheel set below.
const ANYIO: WhisperFilePin = {
  label: "anyio 4.16.0",
  url: `${PYPI}/a9/16/7757fb84c819accc7d7e9af5291b261e4abb8627ee040f99e7d35ef2457a/anyio-4.16.0-py3-none-any.whl`,
  sha256: "c66ae634e0b8228396b801741beb3294326d4b6102f7bba4041c0dfb58c29026",
  bytes: 134521,
};
const CERTIFI: WhisperFilePin = {
  label: "certifi 2026.11.20",
  url: `${PYPI}/6d/39/5eec3296860b94ac20bb8ed807725b88f6adfab3f343df592afd975f5f86/certifi-2026.11.20-py3-none-any.whl`,
  sha256: "7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f",
  bytes: 127913,
};
const CLICK: WhisperFilePin = {
  label: "click 8.5.1",
  url: `${PYPI}/31/7d/164b7ffc8624fe9efb4221bf9af485d5c1e41b9ae118045d2b6dc5457d8b/click-8.5.1-py3-none-any.whl`,
  sha256: "8bb5376d2006950386f8c6427613334a2acadc5f559cb80e638d00b4df957e37",
  bytes: 126163,
};
const FASTER_WHISPER: WhisperFilePin = {
  label: `faster-whisper ${FASTER_WHISPER_VERSION}`,
  url: `${PYPI}/ad/69/28359d152f9e2ec1ff4dff3da47011b6346e9a472f89b409bb13017a7d1f/faster_whisper-1.1.1-py3-none-any.whl`,
  sha256: "5808dc334fb64fb4336921450abccfe5e313a859b31ba61def0ac7f639383d90",
  bytes: 1118368,
};
const FILELOCK: WhisperFilePin = {
  label: "filelock 4.7.0",
  url: `${PYPI}/98/67/9a25620cfe8714d1cbc824dfa137726f51c3f96907d03481d59dc4b9a826/filelock-4.7.0-py3-none-any.whl`,
  sha256: "4683ff145006a0a568ae9ebcacedab5b7c36974ff1852beb8d24eb543b68769b",
  bytes: 250968,
};
const FLATBUFFERS: WhisperFilePin = {
  label: "flatbuffers 26.12.11",
  url: `${PYPI}/e6/7f/bcc7654037a71c703a330be75a85a76b0b548c8d0edbfe092a662d268724/flatbuffers-26.12.11-py3-none-any.whl`,
  sha256: "d66fbef33012bcb895eed8254f91ced8c3d5ef4ed6019ae3fe96195edd53e6b3",
  bytes: 30962,
};
const FSSPEC: WhisperFilePin = {
  label: "fsspec 2026.9.0",
  url: `${PYPI}/6c/c0/a98505f18594f1bce828bb159cec0fcf9860562f1a2c85913409fc8f3d9e/fsspec-2026.9.0-py3-none-any.whl`,
  sha256: "8dd6e646e99ea382bd85f97a45e6b526a442d79423a7dc673f1e2756d05fcb5f",
  bytes: 221738,
};
const H11: WhisperFilePin = {
  label: "h11 0.16.0",
  url: `${PYPI}/04/4b/29cac41a4d98d144bf5f6d33995617b185d14b22401f75ca86f384e87ff1/h11-0.16.0-py3-none-any.whl`,
  sha256: "63cf8bbe7522de3bf65932fda1d9c2772064ffb3dae62d55932da54b31cb6c86",
  bytes: 37515,
};
const HTTPCORE2: WhisperFilePin = {
  label: "httpcore2 2.18.1",
  url: `${PYPI}/3a/99/f09b0debe5548a1c72bda118309d664b281d463670d7afc54094e21784ab/httpcore2-2.18.1-py3-none-any.whl`,
  sha256: "7efa2a2bb6ee1c499859276252e65083b7ac434f9781a96c9a6d7178b9eec252",
  bytes: 87299,
};
const HTTPX2: WhisperFilePin = {
  label: "httpx2 2.18.1",
  url: `${PYPI}/ec/bc/be583006efe6a5bd50d64d3bbbea90d2bd42a5541868eda4d13359e17d18/httpx2-2.18.1-py3-none-any.whl`,
  sha256: "72412b3d2491b60287ed0d261b197e3b1b884212a2054925cc486a8f3d878372",
  bytes: 99428,
};
const HUGGINGFACE_HUB: WhisperFilePin = {
  label: "huggingface_hub 2.8.0",
  url: `${PYPI}/3f/46/7eaf352186f0255785a32016ea418f1f8a835b660a91c2cf14af70474ed5/huggingface_hub-2.8.0-py3-none-any.whl`,
  sha256: "e70940e7dda7b2c49d5bfe521d380501322ba9b96c33745318ffd902793c5ad6",
  bytes: 874943,
};
const IDNA: WhisperFilePin = {
  label: "idna 3.22",
  url: `${PYPI}/30/a7/caf58945e4b58d65a2e1600a58874c054186ed409c4ea39de423a0862dcb/idna-3.22-py3-none-any.whl`,
  sha256: "31a31af1332d71003834bba75d6ace36b5c68932a27e803d745d3fb0e78988e4",
  bytes: 70668,
};
const PACKAGING: WhisperFilePin = {
  label: "packaging 26.4",
  url: `${PYPI}/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl`,
  sha256: "81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2",
  bytes: 140049,
};
const REQUESTS: WhisperFilePin = {
  label: "requests 2.34.2",
  url: `${PYPI}/a0/f4/c67b0b3f1b9245e8d266f0f112c500d50e5b4e83cb6f3b71b6528104182a/requests-2.34.2-py3-none-any.whl`,
  sha256: "2a0d60c172f83ac6ab31e4554906c0f3b3588d37b5cb939b1c061f4907e278e0",
  bytes: 73075,
};
const SETUPTOOLS: WhisperFilePin = {
  label: "setuptools 84.2.1",
  url: `${PYPI}/ef/55/6dc6d6bb953bdfc52519a0059592c52b6e3b8ad51cf8256dffceb55b0610/setuptools-84.2.1-py3-none-any.whl`,
  sha256: "ca140b45d5325a9478f880e351484f62fef15f336462e449ca0c03c873d589c2",
  bytes: 876263,
};
const TQDM: WhisperFilePin = {
  label: "tqdm 4.70.2",
  url: `${PYPI}/62/3b/1be88874b4a3ba59026e1eb28bf3a1e9b56641162e86cbfd38baeb3282d9/tqdm-4.70.2-py3-none-any.whl`,
  sha256: "5420da0446299e28e4ffacbf567e78f76c304202c830ce2d8333284137ec592e",
  bytes: 80326,
};
const TRUSTSTORE: WhisperFilePin = {
  label: "truststore 0.10.5",
  url: `${PYPI}/51/e9/3a7820be2bb0fe53b6bc9c3be26d3d1158004e4c3ab953aa6840b955b1e9/truststore-0.10.5-py3-none-any.whl`,
  sha256: "9aaaedaefaf06d8b206278cf8b5012bc897f485a874503501e12d776df78951c",
  bytes: 19017,
};
const TYPING_EXTENSIONS: WhisperFilePin = {
  label: "typing_extensions 4.16.0",
  url: `${PYPI}/49/d3/b8441a820a491ddfc024b0b0cf0393375b75ea13866d9c66727e54c2fc80/typing_extensions-4.16.0-py3-none-any.whl`,
  sha256: "481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8",
  bytes: 45571,
};
const URLLIB3: WhisperFilePin = {
  label: "urllib3 2.8.1",
  url: `${PYPI}/2a/6c/4df62db7d535c9b55abf7dfc92f86f15234eb82f7f45ce9ffc2be9f70743/urllib3-2.8.1-py3-none-any.whl`,
  sha256: "12e17a1ecf5a4b92c85b50e43c624b039033bf0ffadb98f77cd8e53fa57b0435",
  bytes: 137362,
};

const SHARED_WHEELS: readonly WhisperFilePin[] = [
  ANYIO,
  CERTIFI,
  CLICK,
  FASTER_WHISPER,
  FILELOCK,
  FLATBUFFERS,
  FSSPEC,
  H11,
  HTTPCORE2,
  HTTPX2,
  HUGGINGFACE_HUB,
  IDNA,
  PACKAGING,
  REQUESTS,
  SETUPTOOLS,
  TQDM,
  TRUSTSTORE,
  TYPING_EXTENSIONS,
  URLLIB3,
];

const LINUX_WHEELS: readonly WhisperFilePin[] = [
  {
    label: `av ${PYAV_VERSION}`,
    url: `${PYPI}/27/08/220d5a1ae7e7830d66d041c71e607c1f5df2e3598b12fb406b0d7c2defa7/av-12.3.0-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl`,
    sha256: "32f3eef56b2df289db6105f9fe2ebc9a8134a8adbd62190daeb8e22c4ff47794",
    bytes: 34746451,
  },
  {
    label: "charset_normalizer 3.5.3",
    url: `${PYPI}/67/92/6db11254f4009dd980e17473a0ee4a4b54945df4d8346af4bef8999ab85a/charset_normalizer-3.5.3-cp312-cp312-manylinux1_x86_64.manylinux_2_28_x86_64.manylinux_2_5_x86_64.whl`,
    sha256: "e5e4785d8a0adeadfbdf75f4efc357911842674651cbafd7e97f69b11ec3cbc6",
    bytes: 257134,
  },
  {
    label: `ctranslate2 ${CTRANSLATE2_VERSION}`,
    url: `${PYPI}/e2/f0/3be15ad93c44cf60cd014f8e6f9ee604fc992b671451e480fae40f79ef87/ctranslate2-4.5.0-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl`,
    sha256: "de3c5877fce31a0fcf3b5edbc8d4e6e22fd94a86c6b49680740ef41130efffc1",
    bytes: 38798520,
  },
  {
    label: "hf_xet 1.8.2",
    url: `${PYPI}/5c/10/512cf2d89ed1c9bd559ad6d7c44ef79f956d0ef44cb3817977244c201332/hf_xet-1.8.2-cp38-abi3-manylinux2014_x86_64.manylinux_2_17_x86_64.whl`,
    sha256: "37ca99065226ae1795d51108603d3b7822e2f95b6e643aa10a10ab59d0704802",
    bytes: 4416444,
  },
  {
    label: "numpy 2.5.5",
    url: `${PYPI}/99/61/522b973ba38987b22a4a71beaed2ea6ac9fd4f687baaa2bc9a45100625e0/numpy-2.5.5-cp312-cp312-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl`,
    sha256: "704d819265e5d1064d932968e9ee85fff2103ccc78c05b878c06943ba27b8507",
    bytes: 15720599,
  },
  {
    label: "onnxruntime 1.32.0",
    url: `${PYPI}/a3/81/55845186c20cba59f614991f4065dea148e48eeb9749893768c85ce64327/onnxruntime-1.32.0-cp312-cp312-manylinux_2_28_x86_64.whl`,
    sha256: "99e1074c4b2197accd5073052a465361be17b89c093b8ffb6e6bd8f986c52df8",
    bytes: 27780211,
  },
  {
    label: "protobuf 7.37.1",
    url: `${PYPI}/75/4d/b7a3fe939b2401acba4492e7b19881c001cc3de7a2e500147cb7832b880c/protobuf-7.37.1-cp310-abi3-manylinux2014_x86_64.whl`,
    sha256: "bd78ca54d30a0569dafd4230d20891906145c06a98343e83bf71b186fca81417",
    bytes: 360691,
  },
  {
    label: "PyYAML 6.0.5",
    url: `${PYPI}/04/ab/fceba584a2f90d2a598200c932c94f1c2ce6f01290a0b0a4971097e46004/pyyaml-6.0.5-cp312-cp312-manylinux2014_x86_64.manylinux_2_17_x86_64.manylinux_2_28_x86_64.whl`,
    sha256: "16aa9de7f6e3f71936a4bd131b00fe968a35c5964ae7a2af6395c69686860426",
    bytes: 848765,
  },
  {
    label: "tokenizers 0.23.3",
    url: `${PYPI}/3a/40/6706b82693715581457c6d5423eaa7faae576bb0526c5738a57085eb4449/tokenizers-0.23.3-cp310-abi3-manylinux_2_17_x86_64.manylinux2014_x86_64.whl`,
    sha256: "376851d22bcf9d650a5c3090bb83e6cf9e895fbf0595369fa4cd43c1f69b5f87",
    bytes: 3396193,
  },
];

const WIN_WHEELS: readonly WhisperFilePin[] = [
  {
    label: `av ${PYAV_VERSION}`,
    url: `${PYPI}/96/67/9f1c444864d4f3e3773100b9ed20e670f80d5575b7a8fd53cca20de9d681/av-12.3.0-cp312-cp312-win_amd64.whl`,
    sha256: "62d036ee8321d67190887012c3dbcd1ad83248603cc29ea75fbb75835b8d6e6e",
    bytes: 25977611,
  },
  {
    label: "charset_normalizer 3.5.3",
    url: `${PYPI}/82/78/7913aa5816c1606298274f47caf208efdd4245a0da1e309a13e518cc007b/charset_normalizer-3.5.3-cp312-cp312-win_amd64.whl`,
    sha256: "40b2ba91f0851aa864994b3c7022e4d96d09026717e6a72e44410d6fb3a74a13",
    bytes: 214472,
  },
  {
    label: `ctranslate2 ${CTRANSLATE2_VERSION}`,
    url: `${PYPI}/66/97/e50a97b0025baac851ce68928ee51ceadc9f0f9e0b9b543dd32da56d5571/ctranslate2-4.5.0-cp312-cp312-win_amd64.whl`,
    sha256: "a16a784ec7924166bdf3e86754feda0441f04d9851fc3412f34f1e2de7cbd51b",
    bytes: 19464880,
  },
  {
    label: "hf_xet 1.8.2",
    url: `${PYPI}/1c/6a/4339ce338aac94277456b0e9fd6dde4c5673fce39980c23c62847777b704/hf_xet-1.8.2-cp38-abi3-win_amd64.whl`,
    sha256: "314b8ad7f03acfa754cbe42f4e3776da9b5f5e53ee833a5de529ed098cceaaa2",
    bytes: 4147924,
  },
  {
    label: "numpy 2.5.5",
    url: `${PYPI}/d1/71/b1ce51834c21020d189332979d38ba7350eb6cd7ca8c8ec424a663b0ca6f/numpy-2.5.5-cp312-cp312-win_amd64.whl`,
    sha256: "919eb420662b0b4ba34889df503f3d5329775b0c1d5f7e5f5af4fba8315b1e30",
    bytes: 12580189,
  },
  {
    label: "onnxruntime 1.32.0",
    url: `${PYPI}/a9/3e/27039badc39a1b01628b6b40b1ff1bf4a886e6dfb2f311c483606b7c86f7/onnxruntime-1.32.0-cp312-cp312-win_amd64.whl`,
    sha256: "efe7456952c243a05a53d5b8732953625144642c2f3989094277f6217f0c0c40",
    bytes: 16698767,
  },
  {
    label: "protobuf 7.37.1",
    url: `${PYPI}/42/58/ad17a11e101083565f338e9d21aa31bff4a10a81cbfec25f3dc6153bee11/protobuf-7.37.1-cp310-abi3-win_amd64.whl`,
    sha256: "95e9203bdda228df098d4edee78602d00d31939189cddebd488e2c3990834cc8",
    bytes: 473735,
  },
  {
    label: "PyYAML 6.0.5",
    url: `${PYPI}/53/e8/1f393fa258c0f26d284e8d511b928106754871d2b62a1bb3365aaf220540/pyyaml-6.0.5-cp312-cp312-win_amd64.whl`,
    sha256: "f570b8a68c24563f835c398a63114daabc93edac6d96500018bf944ebe6b3e17",
    bytes: 154977,
  },
  {
    label: "tokenizers 0.23.3",
    url: `${PYPI}/d1/6c/24f074c9a0efb98e61b20aafe6b2641922d5db24e447d5d6daffd9e17555/tokenizers-0.23.3-cp310-abi3-win_amd64.whl`,
    sha256: "1f0823bb00c5fdc98e487354d54dd55a03848d61a1a0bf29a68c77f24f3b26c3",
    bytes: 2872101,
  },
];

const MAC_WHEELS: readonly WhisperFilePin[] = [
  {
    label: `av ${PYAV_VERSION}`,
    url: `${PYPI}/ef/7d/9126abdafe20fa73d2c19fd108450363253cfea283c350618cc1434f473c/av-12.3.0-cp312-cp312-macosx_11_0_arm64.whl`,
    sha256: "028d8b40308536f740dace3efd0178eb96825b414897c9594fb74136532901cb",
    bytes: 19928928,
  },
  {
    label: "coloredlogs 15.0.1",
    url: `${PYPI}/a7/06/3d6badcf13db419e25b07041d9c7b4a2c331d3f4e7134445ec5df57714cd/coloredlogs-15.0.1-py2.py3-none-any.whl`,
    sha256: "612ee75c546f53e92e70049c9dbfcc18c935a2b9a53b66085ce9ef6a6e5c0934",
    bytes: 46018,
  },
  {
    label: "charset_normalizer 3.5.3",
    url: `${PYPI}/c6/3b/df144a2ee54de30605fb046b80c5948dca47499383e5efecfbca3c46c2f7/charset_normalizer-3.5.3-cp312-cp312-macosx_10_13_universal2.whl`,
    sha256: "92bf85ecec3ad6374ae50d870bd1deb34de12bc1158b5fd09036d4c435c6f58c",
    bytes: 388675,
  },
  {
    label: `ctranslate2 ${CTRANSLATE2_VERSION}`,
    url: `${PYPI}/30/54/d65d3ae24ffd82581e4b0823960d81cfe753dd8f118cf9ef2106632e1909/ctranslate2-4.5.0-cp312-cp312-macosx_11_0_arm64.whl`,
    sha256: "1a0509f172edc994aec6870fe0a90c799d85fd7ddf564059d25b60932ab2e2c4",
    bytes: 1357850,
  },
  {
    label: "hf_xet 1.8.2",
    url: `${PYPI}/9a/81/e58d9a7790b05d6a8cbcc542780ebef1683595b67a7be077454693d609e8/hf_xet-1.8.2-cp38-abi3-macosx_11_0_arm64.whl`,
    sha256: "64917f32e5e92494afec745d5cdaddf0cd9a3dbb7939eeb1b223c5a5e108457e",
    bytes: 3721200,
  },
  {
    label: "humanfriendly 10.1",
    url: `${PYPI}/23/2a/7db7d97bcb0e3ba7846805b745aa1eb3acbce80f0028c9828056e09b6273/humanfriendly-10.1-py2.py3-none-any.whl`,
    sha256: "4b81ab6caae69668d04ba85f5446bf193a96e98ecc585ed211043892e912ac87",
    bytes: 86889,
  },
  {
    label: "mpmath 1.3.0",
    url: `${PYPI}/43/e3/7d92a15f894aa0c9c4b49b8ee9ac9850d6e63b03c9c32c0367a13ae62209/mpmath-1.3.0-py3-none-any.whl`,
    sha256: "a0b2b9fe80bbcd81a6647ff13108738cfb482d481d826cc0e02f5b35e5c88d2c",
    bytes: 536198,
  },
  {
    label: "numpy 2.5.5",
    url: `${PYPI}/5c/f4/06db317e93dd6d618786004c1761214b113832bb77294c8513776956702a/numpy-2.5.5-cp312-cp312-macosx_11_0_arm64.whl`,
    sha256: "b96e9ee49ccbdb5676359f852a4497f7a9c5df6c377d8877f5330d6fd3ff42e4",
    bytes: 10749920,
  },
  {
    label: "onnxruntime 1.19.2",
    url: `${PYPI}/f2/a5/2a02687a88fc8a2507bef65876c90e96b9f8de5ba1f810acbf67c140fc67/onnxruntime-1.19.2-cp312-cp312-macosx_11_0_universal2.whl`,
    sha256: "68e7051bef9cfefcbb858d2d2646536829894d72a4130c24019219442b1dd2ed",
    bytes: 16790434,
  },
  {
    label: "protobuf 7.37.1",
    url: `${PYPI}/ec/5e/92e4f253cdc5a3c5ff1ddddef8342294480e75d7fd36cf3b0329ee21fa67/protobuf-7.37.1-cp310-abi3-macosx_10_9_universal2.whl`,
    sha256: "e68478a816f168492354ee05fea56fd114ecf3d19014a9e8bd2afb15ecb82713",
    bytes: 486514,
  },
  {
    label: "PyYAML 6.0.5",
    url: `${PYPI}/b1/7a/7f92e1d4288a0b20e2657a2438b3d1df8a07bc3c65dc16eed469a0e7bf7e/pyyaml-6.0.5-cp312-cp312-macosx_11_0_arm64.whl`,
    sha256: "33484b3c959ab405a3b120f664b0d8eb6aeae302b4e3fe3eab0e558d9eac7b5c",
    bytes: 180072,
  },
  {
    label: "sympy 1.14.0",
    url: `${PYPI}/a2/09/77d55d46fd61b4a135c444fc97158ef34a095e5681d0a6c10b75bf356191/sympy-1.14.0-py3-none-any.whl`,
    sha256: "e091cc3e99d2141a0ba2847328f5479b05d94a6635cb96148ccb3f34671bd8f5",
    bytes: 6299353,
  },
  {
    label: "tokenizers 0.23.3",
    url: `${PYPI}/b2/72/01e49f032bb346e5aaf06c10c74fe8aeec847173adbadd66eb7c53054bf2/tokenizers-0.23.3-cp310-abi3-macosx_11_0_arm64.whl`,
    sha256: "68649e97d5b43c44c031d8d848874a6eecae8f8fe40ea989aa777a5a83aca716",
    bytes: 3101381,
  },
];

export const WHISPER_PINS: Record<WhisperPlatformKey, WhisperPlatformPins> = {
  "linux-x64": { python: PYTHON["linux-x64"], wheels: [...SHARED_WHEELS, ...LINUX_WHEELS] },
  "win-x64": { python: PYTHON["win-x64"], wheels: [...SHARED_WHEELS, ...WIN_WHEELS] },
  "mac-arm64": { python: PYTHON["mac-arm64"], wheels: [...SHARED_WHEELS, ...MAC_WHEELS] },
};

export function whisperPlatformKey(platform: NodeJS.Platform, arch: string): WhisperPlatformKey | null {
  if (platform === "linux" && arch === "x64") return "linux-x64";
  if (platform === "win32" && arch === "x64") return "win-x64";
  if (platform === "darwin" && arch === "arm64") return "mac-arm64";
  return null;
}

/** The pinned Python archive and wheel set for a computer, or null when unsupported. */
export function whisperReleaseAsset(platform: NodeJS.Platform, arch: string): WhisperPlatformPins | null {
  const key = whisperPlatformKey(platform, arch);
  return key ? WHISPER_PINS[key] : null;
}

export function whisperUnsupportedReason(platform: NodeJS.Platform, arch: string): string {
  if (platform === "linux" && arch === "arm64") return "Transcription is not available for this computer: Linux on ARM is not supported. A 64-bit x86 PC is required.";
  if (platform === "darwin" && arch === "x64") return "Transcription is not available for this computer: this Mac is Intel. An Apple Silicon Mac is required.";
  if (platform === "win32" && arch === "arm64") return "Transcription is not available for this computer: Windows on ARM is not supported. 64-bit Windows on Intel or AMD is required.";
  if (arch === "ia32" || arch === "arm") return "Transcription is not available for this computer: a 64-bit system is required.";
  return `Transcription is not available for this computer (${platform}/${arch}).`;
}

/** Total download bytes for a platform's pinned runtime (Python plus wheels). */
export function whisperPlanBytes(pins: WhisperPlatformPins): number {
  return pins.wheels.reduce((sum, wheel) => sum + wheel.bytes, pins.python.bytes);
}
