// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * ProofLens — ProofNFT Contract
 *
 * ERC-721 where each token IS a cryptographic proof.
 * The NFT carries the moment hash, timestamp, submitter, and
 * a link to the on-chain verification record.
 *
 * Minting is gated: only the proofRegistry can mint (via IProofNFT hook).
 * The token metadata is fully on-chain — no IPFS dependency for the proof itself.
 *
 * Token ID = uint256(keccak256(proofHash)) for deterministic lookup.
 */

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

contract ProofNFT is ERC721, Ownable {

    // ─── Registry authorization ───────────────────────────────────────────────

    address public proofRegistry;

    modifier onlyRegistry() {
        require(msg.sender == proofRegistry, "ProofNFT: caller is not registry");
        _;
    }

    // ─── Proof metadata (fully on-chain) ─────────────────────────────────────

    struct ProofMetadata {
        bytes32 proofHash;       // The moment hash
        uint256 timestamp;       // Block timestamp when minted
        address submitter;       // Who submitted the original proof
        uint8   category;        // 0=Personal 1=Journalistic 2=Legal 3=Scientific 4=Commercial
        uint256 chainId;         // Which chain the registry lives on
        string  verifyUrl;       // https://prooflens.io/verify/<hash>
        uint256 mintedAt;        // When this NFT was minted
    }

    mapping(uint256 => ProofMetadata) public proofData;
    mapping(bytes32 => uint256)       public hashToTokenId;   // hash → tokenId lookup

    uint256 public totalMinted;

    // ─── Events ───────────────────────────────────────────────────────────────

    event ProofMinted(
        uint256 indexed tokenId,
        bytes32 indexed proofHash,
        address indexed submitter,
        uint8   category
    );

    // ─── Constructor ──────────────────────────────────────────────────────────

    constructor(address _registry)
        ERC721("ProofLens Moment", "MOMENT")
    {
        proofRegistry = _registry;
    }

    // ─── Registry functions ───────────────────────────────────────────────────

    /**
     * @dev Called by proofRegistry.mintProofNFT()
     * TokenId is deterministic: uint256(keccak256(proofHash))
     */
    function mint(
        address   to,
        bytes32   proofHash,
        uint256   timestamp,
        uint8     category,
        string calldata verifyUrl
    ) external onlyRegistry returns (uint256 tokenId) {

        tokenId = uint256(proofHash);
        require(!_tokenExists(tokenId), "ProofNFT: already minted");

        _safeMint(to, tokenId);

        proofData[tokenId] = ProofMetadata({
            proofHash:  proofHash,
            timestamp:  timestamp,
            submitter:  to,
            category:   category,
            chainId:    block.chainid,
            verifyUrl:  verifyUrl,
            mintedAt:   block.timestamp
        });

        hashToTokenId[proofHash] = tokenId;
        totalMinted++;

        emit ProofMinted(tokenId, proofHash, to, category);
    }

    // ─── Metadata ─────────────────────────────────────────────────────────────

    /**
     * @dev On-chain SVG tokenURI — no external dependency.
     * Renders a minimal proof card as base64-encoded SVG.
     */
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        require(_tokenExists(tokenId), "ProofNFT: token does not exist");

        ProofMetadata memory m = proofData[tokenId];
        string memory hashStr  = _toHexStr(m.proofHash);
        string memory catStr   = _categoryName(m.category);
        string memory dateStr  = _formatTimestamp(m.timestamp);

        string memory svg = string(abi.encodePacked(
            '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" style="background:#000;font-family:monospace">',
            '<rect x="10" y="10" width="580" height="380" rx="4" fill="none" stroke="#00ff88" stroke-width="1"/>',
            '<text x="30" y="50" fill="#00ff88" font-size="20" font-weight="bold">PROOFLENS MOMENT</text>',
            '<text x="30" y="80" fill="#555" font-size="10">CRYPTOGRAPHIC PROOF OF PHYSICAL REALITY</text>',
            '<line x1="30" y1="95" x2="570" y2="95" stroke="#1f1f1f"/>',
            '<text x="30" y="130" fill="#555" font-size="10">PROOF HASH</text>',
            '<text x="30" y="148" fill="#e8e8e8" font-size="11">', hashStr, '</text>',
            '<text x="30" y="195" fill="#555" font-size="10">CATEGORY</text>',
            '<text x="30" y="213" fill="#00ff88" font-size="14">', catStr, '</text>',
            '<text x="200" y="195" fill="#555" font-size="10">TIMESTAMP</text>',
            '<text x="200" y="213" fill="#e8e8e8" font-size="12">', dateStr, '</text>',
            '<text x="30" y="260" fill="#555" font-size="10">SUBMITTER</text>',
            '<text x="30" y="278" fill="#e8e8e8" font-size="11">', _toAddrStr(m.submitter), '</text>',
            '<text x="30" y="350" fill="#555" font-size="9">', m.verifyUrl, '</text>',
            '<text x="30" y="375" fill="#1f1f1f" font-size="9">CHAIN ID: ', _uintToStr(m.chainId), ' | TOKEN: ', _uintToStr(tokenId % 1e10), '</text>',
            '</svg>'
        ));

        string memory base64Svg = _base64Encode(bytes(svg));

        string memory json = string(abi.encodePacked(
            '{"name":"ProofLens Moment #', _uintToStr(tokenId % 1e6), '",',
            '"description":"Cryptographically provable physical moment anchored to the Base blockchain.",',
            '"image":"data:image/svg+xml;base64,', base64Svg, '",',
            '"attributes":[',
            '{"trait_type":"Category","value":"', catStr, '"},',
            '{"trait_type":"Timestamp","value":"', dateStr, '"},',
            '{"trait_type":"Chain","value":"Base"},',
            '{"trait_type":"Verified","value":"true"}',
            ']}'
        ));

        return string(abi.encodePacked(
            'data:application/json;base64,',
            _base64Encode(bytes(json))
        ));
    }

    // ─── Admin ────────────────────────────────────────────────────────────────

    function setRegistry(address _registry) external onlyOwner {
        proofRegistry = _registry;
    }

    // ─── Helpers ──────────────────────────────────────────────────────────────

    function _tokenExists(uint256 tokenId) internal view returns (bool) {
        return _ownerOf(tokenId) != address(0);
    }

    function _toHexStr(bytes32 b) internal pure returns (string memory) {
        bytes memory h = "0123456789abcdef";
        bytes memory s = new bytes(66);
        s[0] = '0'; s[1] = 'x';
        for (uint i = 0; i < 32; i++) {
            s[2 + i*2]     = h[uint8(b[i]) >> 4];
            s[2 + i*2 + 1] = h[uint8(b[i]) & 0xf];
        }
        return string(s);
    }

    function _toAddrStr(address a) internal pure returns (string memory) {
        bytes memory h = "0123456789abcdef";
        bytes memory s = new bytes(42);
        s[0] = '0'; s[1] = 'x';
        for (uint i = 0; i < 20; i++) {
            s[2 + i*2]     = h[uint8(bytes20(a)[i]) >> 4];
            s[2 + i*2 + 1] = h[uint8(bytes20(a)[i]) & 0xf];
        }
        return string(s);
    }

    function _uintToStr(uint256 v) internal pure returns (string memory) {
        if (v == 0) return "0";
        uint256 temp = v;
        uint256 digits;
        while (temp != 0) { digits++; temp /= 10; }
        bytes memory buf = new bytes(digits);
        while (v != 0) { digits--; buf[digits] = bytes1(uint8(48 + v % 10)); v /= 10; }
        return string(buf);
    }

    function _formatTimestamp(uint256 ts) internal pure returns (string memory) {
        // Returns YYYY-MM-DD HH:MM UTC (approximate, no leap year correction for brevity)
        uint256 s  = ts % 60;
        uint256 m  = (ts / 60) % 60;
        uint256 h  = (ts / 3600) % 24;
        uint256 d  = ts / 86400;
        uint256 yr = 1970;
        while (true) {
            uint256 dy = (yr % 4 == 0 && (yr % 100 != 0 || yr % 400 == 0)) ? 366 : 365;
            if (d < dy) break;
            d -= dy; yr++;
        }
        uint8[12] memory dm = [31,28,31,30,31,30,31,31,30,31,30,31];
        if (yr % 4 == 0 && (yr % 100 != 0 || yr % 400 == 0)) dm[1] = 29;
        uint256 mo = 1;
        for (; mo <= 12; mo++) {
            if (d < dm[mo-1]) break;
            d -= dm[mo-1];
        }
        d += 1;
        return string(abi.encodePacked(
            _p2(yr % 10000), "-", _p2(mo), "-", _p2(d), " ",
            _p2(h), ":", _p2(m), " UTC"
        ));
    }

    function _p2(uint256 v) internal pure returns (string memory) {
        if (v < 10) return string(abi.encodePacked("0", _uintToStr(v)));
        return _uintToStr(v);
    }

    function _categoryName(uint8 c) internal pure returns (string memory) {
        if (c == 0) return "Personal";
        if (c == 1) return "Journalistic";
        if (c == 2) return "Legal";
        if (c == 3) return "Scientific";
        if (c == 4) return "Commercial";
        return "Unknown";
    }

    // Minimal base64 encoder (no padding variant for JSON embedding)
    bytes internal constant BASE64_TABLE =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    function _base64Encode(bytes memory data) internal pure returns (string memory) {
        if (data.length == 0) return "";
        uint256 encodedLen = 4 * ((data.length + 2) / 3);
        bytes memory result = new bytes(encodedLen);
        bytes memory table  = BASE64_TABLE;
        uint256 i;
        uint256 j;
        for (; i + 3 <= data.length; i += 3) {
            uint24 value = (uint24(uint8(data[i])) << 16) |
                           (uint24(uint8(data[i+1])) << 8) |
                            uint24(uint8(data[i+2]));
            result[j++] = table[(value >> 18) & 0x3F];
            result[j++] = table[(value >> 12) & 0x3F];
            result[j++] = table[(value >>  6) & 0x3F];
            result[j++] = table[ value        & 0x3F];
        }
        if (i < data.length) {
            uint24 value = uint24(uint8(data[i])) << 16;
            if (i + 1 < data.length) value |= uint24(uint8(data[i+1])) << 8;
            result[j++] = table[(value >> 18) & 0x3F];
            result[j++] = table[(value >> 12) & 0x3F];
            result[j++] = (i + 1 < data.length) ? table[(value >> 6) & 0x3F] : bytes1("=");
            result[j++] = bytes1("=");
        }
        return string(result);
    }
}
