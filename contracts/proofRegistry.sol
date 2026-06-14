// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * ╔═══════════════════════════════════════════════════════════╗
 * ║           PROOFLENS REGISTRY v2 — HOLYAXIOM              ║
 * ║           Deployed on Base (Ethereum L2)                  ║
 * ╠═══════════════════════════════════════════════════════════╣
 * ║  If it is not signed, it did not happen.                  ║
 * ║  If it is not timestamped, it cannot be trusted.          ║
 * ║  If it is not decentralized, it can be altered.           ║
 * ╚═══════════════════════════════════════════════════════════╝
 *
 * v2 features:
 *   - Proof categories (personal, journalistic, legal, scientific, commercial)
 *   - Challenge/dispute mechanism with 0.01 ETH bond
 *   - Reputation scoring per submitter (signed int256)
 *   - Batch proof submission
 *   - NFT minting hook (IProofNFT)
 *   - Geographic anchor embedding
 *   - setNFTContract() for post-deploy wiring
 */

interface IProofNFT {
    function mint(
        address   to,
        bytes32   proofHash,
        uint256   timestamp,
        uint8     category,
        string calldata verifyUrl
    ) external returns (uint256 tokenId);
}

contract ProofRegistry {

    // ─── Enums ────────────────────────────────────────────────────────────────

    enum Category { PERSONAL, JOURNALISTIC, LEGAL, SCIENTIFIC, COMMERCIAL }
    enum Status   { PRIVATE, RELEASED, CHALLENGED, INVALIDATED }

    // ─── Events ───────────────────────────────────────────────────────────────

    event ProofSubmitted(
        bytes32 indexed proofHash,
        address indexed submitter,
        Category        category,
        uint256         captureTimestamp,
        uint256         blockTimestamp
    );

    event ProofReleased  (bytes32 indexed proofHash, uint256 releaseTimestamp);
    event ProofChallenged(bytes32 indexed proofHash, address challenger, string reason);
    event ChallengeResolved(bytes32 indexed proofHash, bool upheld, address winner);
    event ReputationChanged(address indexed user, int256 delta, int256 newScore);
    event ProofNFTMinted (bytes32 indexed proofHash, uint256 tokenId);

    // ─── Data model ───────────────────────────────────────────────────────────

    struct GeoAnchor {
        int64  lat;       // degrees × 1e6
        int64  lon;
        uint32 accuracy;  // meters
        bool   set;
    }

    struct Challenge {
        address challenger;
        string  reason;
        uint256 stakedAmount;
        uint256 createdAt;
        uint256 resolvedAt;
        bool    resolved;
        bool    upheld;
    }

    struct Moment {
        bytes32   fullHash;
        address   submitter;
        string    deviceId;
        uint256   captureTimestamp;
        uint256   blockTimestamp;   // used as existence flag: nonzero = exists
        bytes     signature;
        Category  category;
        Status    status;
        uint256   releaseTimestamp;
        GeoAnchor geo;
        uint256   chunkCount;
        uint256   sizeBytes;
        string    mimeType;
        bool      nftMinted;
        uint256   nftTokenId;
    }

    // ─── Storage ──────────────────────────────────────────────────────────────

    mapping(bytes32 => Moment)    public moments;
    mapping(bytes32 => Challenge) public challenges;
    mapping(address => int256)    public reputation;
    mapping(address => uint256)   public proofCount;

    bytes32[] public allHashes;

    uint256 public constant SUBMIT_FEE     = 0.001 ether;
    uint256 public constant CHALLENGE_BOND = 0.01  ether;
    uint256 public constant CHALLENGE_TTL  = 7 days;

    address public owner;
    address public nftContract;
    bool    public mintingEnabled;
    uint256 public totalFeesCollected;

    string  public constant BASE_VERIFY_URL = "https://prooflens.io/verify/";

    // ─── Constructor ──────────────────────────────────────────────────────────

    constructor() {
        owner = msg.sender;
    }

    // ─── Modifiers ────────────────────────────────────────────────────────────

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    modifier proofExists(bytes32 _hash) {
        require(moments[_hash].blockTimestamp != 0, "Proof not found");
        _;
    }

    // ─── Submit ───────────────────────────────────────────────────────────────

    /**
     * @notice Submit a new Moment proof.
     * @param _hash             SHA-256 hash chain root of the recording
     * @param _deviceId         Device ID (public key derived, e.g. PL-XXXX)
     * @param _captureTimestamp Unix seconds when recording started
     * @param _signature        ECDSA P-256 signature of _hash by device key
     * @param _category         Proof category enum value
     * @param _chunkCount       Number of 1-second recording chunks
     * @param _sizeBytes        Raw blob size
     * @param _mimeType         e.g. "video/webm"
     */
    function submitProof(
        bytes32          _hash,
        string  calldata _deviceId,
        uint256          _captureTimestamp,
        bytes   calldata _signature,
        Category         _category,
        uint256          _chunkCount,
        uint256          _sizeBytes,
        string  calldata _mimeType
    ) external payable {
        require(msg.value >= SUBMIT_FEE,                    "Insufficient fee");
        require(moments[_hash].blockTimestamp == 0,         "Proof already exists");
        require(_captureTimestamp <= block.timestamp + 300, "Timestamp too far in future");

        moments[_hash] = Moment({
            fullHash:         _hash,
            submitter:        msg.sender,
            deviceId:         _deviceId,
            captureTimestamp: _captureTimestamp,
            blockTimestamp:   block.timestamp,
            signature:        _signature,
            category:         _category,
            status:           Status.PRIVATE,
            releaseTimestamp: 0,
            geo:              GeoAnchor(0, 0, 0, false),
            chunkCount:       _chunkCount,
            sizeBytes:        _sizeBytes,
            mimeType:         _mimeType,
            nftMinted:        false,
            nftTokenId:       0
        });

        allHashes.push(_hash);
        proofCount[msg.sender]++;
        totalFeesCollected += msg.value;

        _changeReputation(msg.sender, 1);

        emit ProofSubmitted(_hash, msg.sender, _category, _captureTimestamp, block.timestamp);
    }

    /**
     * @notice Submit a Moment with geographic anchor.
     */
    function submitProofWithGeo(
        bytes32          _hash,
        string  calldata _deviceId,
        uint256          _captureTimestamp,
        bytes   calldata _signature,
        Category         _category,
        uint256          _chunkCount,
        uint256          _sizeBytes,
        string  calldata _mimeType,
        int64            _lat,
        int64            _lon,
        uint32           _geoAccuracy
    ) external payable {
        require(msg.value >= SUBMIT_FEE,                    "Insufficient fee");
        require(moments[_hash].blockTimestamp == 0,         "Proof already exists");
        require(_captureTimestamp <= block.timestamp + 300, "Timestamp too far in future");

        moments[_hash] = Moment({
            fullHash:         _hash,
            submitter:        msg.sender,
            deviceId:         _deviceId,
            captureTimestamp: _captureTimestamp,
            blockTimestamp:   block.timestamp,
            signature:        _signature,
            category:         _category,
            status:           Status.PRIVATE,
            releaseTimestamp: 0,
            geo:              GeoAnchor(_lat, _lon, _geoAccuracy, true),
            chunkCount:       _chunkCount,
            sizeBytes:        _sizeBytes,
            mimeType:         _mimeType,
            nftMinted:        false,
            nftTokenId:       0
        });

        allHashes.push(_hash);
        proofCount[msg.sender]++;
        totalFeesCollected += msg.value;

        _changeReputation(msg.sender, 1);
        emit ProofSubmitted(_hash, msg.sender, _category, _captureTimestamp, block.timestamp);
    }

    /**
     * @notice Batch-submit multiple proof hashes in one tx. Cheaper for bulk workflows.
     */
    function submitBatch(
        bytes32[] calldata _hashes,
        string    calldata _deviceId,
        uint256[] calldata _timestamps,
        Category           _category
    ) external payable {
        require(_hashes.length == _timestamps.length, "Length mismatch");
        require(msg.value >= SUBMIT_FEE * _hashes.length, "Insufficient fee");

        for (uint256 i = 0; i < _hashes.length; i++) {
            bytes32 h = _hashes[i];
            if (moments[h].blockTimestamp != 0) continue;  // skip duplicates

            moments[h].fullHash          = h;
            moments[h].submitter         = msg.sender;
            moments[h].deviceId          = _deviceId;
            moments[h].captureTimestamp  = _timestamps[i];
            moments[h].blockTimestamp    = block.timestamp;
            moments[h].category          = _category;
            moments[h].status            = Status.PRIVATE;

            allHashes.push(h);
            proofCount[msg.sender]++;
        }

        totalFeesCollected += msg.value;
    }

    // ─── Release ─────────────────────────────────────────────────────────────

    function releaseProof(bytes32 _hash)
        external
        proofExists(_hash)
    {
        Moment storage m = moments[_hash];
        require(m.submitter == msg.sender,  "Not submitter");
        require(m.status == Status.PRIVATE, "Not private");

        m.status           = Status.RELEASED;
        m.releaseTimestamp = block.timestamp;

        emit ProofReleased(_hash, block.timestamp);
    }

    // ─── Challenge ────────────────────────────────────────────────────────────

    function challengeProof(bytes32 _hash, string calldata _reason, bytes32 /*_evidenceHash*/)
        external
        payable
        proofExists(_hash)
    {
        require(msg.value >= CHALLENGE_BOND,               "Must stake challenge bond");
        require(moments[_hash].status == Status.RELEASED,  "Only released proofs");
        require(challenges[_hash].challenger == address(0),"Already challenged");

        challenges[_hash] = Challenge({
            challenger:   msg.sender,
            reason:       _reason,
            stakedAmount: msg.value,
            createdAt:    block.timestamp,
            resolvedAt:   0,
            resolved:     false,
            upheld:       false
        });

        moments[_hash].status = Status.CHALLENGED;

        emit ProofChallenged(_hash, msg.sender, _reason);
    }

    function resolveChallenge(bytes32 _hash, bool _challengeValid, bytes32 /*_responseHash*/)
        external
        onlyOwner
        proofExists(_hash)
    {
        Challenge storage c = challenges[_hash];
        Moment    storage m = moments[_hash];
        require(!c.resolved, "Already resolved");

        c.resolved   = true;
        c.resolvedAt = block.timestamp;
        c.upheld     = _challengeValid;

        if (_challengeValid) {
            m.status = Status.INVALIDATED;
            _changeReputation(m.submitter,   -10);
            _changeReputation(c.challenger,    5);
            payable(c.challenger).transfer(c.stakedAmount);
        } else {
            m.status = Status.RELEASED;
            _changeReputation(m.submitter,    3);
            _changeReputation(c.challenger,  -3);
            // Bond retained in contract
        }

        emit ChallengeResolved(_hash, _challengeValid,
            _challengeValid ? c.challenger : m.submitter);
    }

    // ─── NFT Minting ─────────────────────────────────────────────────────────

    function mintProofNFT(bytes32 _hash)
        external
        proofExists(_hash)
    {
        Moment storage m = moments[_hash];
        require(m.submitter == msg.sender,            "Not submitter");
        require(m.status == Status.RELEASED,          "Must be released first");
        require(!m.nftMinted,                         "Already minted");
        require(mintingEnabled && nftContract != address(0), "Minting not enabled");

        string memory verifyUrl = string(abi.encodePacked(
            BASE_VERIFY_URL, _toHexStr(_hash)
        ));

        uint256 tokenId = IProofNFT(nftContract).mint(
            msg.sender,
            _hash,
            m.blockTimestamp,
            uint8(m.category),
            verifyUrl
        );

        m.nftMinted  = true;
        m.nftTokenId = tokenId;

        emit ProofNFTMinted(_hash, tokenId);
    }

    // ─── Views ────────────────────────────────────────────────────────────────

    function verifyProof(bytes32 _hash) external view returns (
        bool     exists,
        Status   status,
        Category category,
        uint256  captureTimestamp,
        uint256  blockTimestamp,
        uint256  releaseTimestamp,
        address  submitter,
        string  memory deviceId,
        uint256  chunkCount,
        int256   submitterReputation,
        bool     hasGeo,
        bool     nftMinted
    ) {
        Moment storage m = moments[_hash];
        return (
            m.blockTimestamp != 0,
            m.status,
            m.category,
            m.captureTimestamp,
            m.blockTimestamp,
            m.releaseTimestamp,
            m.submitter,
            m.deviceId,
            m.chunkCount,
            reputation[m.submitter],
            m.geo.set,
            m.nftMinted
        );
    }

    function getGeo(bytes32 _hash) external view returns (
        int64 lat, int64 lon, uint32 accuracy, bool set
    ) {
        GeoAnchor storage g = moments[_hash].geo;
        return (g.lat, g.lon, g.accuracy, g.set);
    }

    function getChallenge(bytes32 _hash) external view returns (
        address challenger,
        string  memory reason,
        uint256 stakedAmount,
        uint256 createdAt,
        bool    resolved,
        bool    upheld
    ) {
        Challenge storage c = challenges[_hash];
        return (c.challenger, c.reason, c.stakedAmount, c.createdAt, c.resolved, c.upheld);
    }

    function totalProofs()   external view returns (uint256) { return allHashes.length; }
    function getReputation(address user) external view returns (int256) { return reputation[user]; }

    // ─── Admin ────────────────────────────────────────────────────────────────

    function setNFTContract(address _nft) external onlyOwner {
        nftContract    = _nft;
        mintingEnabled = (_nft != address(0));
    }

    function setMintingEnabled(bool _enabled) external onlyOwner {
        require(nftContract != address(0), "Set NFT contract first");
        mintingEnabled = _enabled;
    }

    function transferOwnership(address _new) external onlyOwner {
        require(_new != address(0), "Zero address");
        owner = _new;
    }

    function withdraw() external onlyOwner {
        payable(owner).transfer(address(this).balance);
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    function _toHexStr(bytes32 b) internal pure returns (string memory) {
        bytes memory h = "0123456789abcdef";
        bytes memory s = new bytes(66);
        s[0] = '0'; s[1] = 'x';
        for (uint i = 0; i < 32; i++) {
            s[2 + i * 2]     = h[uint8(b[i]) >> 4];
            s[2 + i * 2 + 1] = h[uint8(b[i]) & 0xf];
        }
        return string(s);
    }

    function _changeReputation(address user, int256 delta) internal {
        reputation[user] += delta;
        emit ReputationChanged(user, delta, reputation[user]);
    }
}
