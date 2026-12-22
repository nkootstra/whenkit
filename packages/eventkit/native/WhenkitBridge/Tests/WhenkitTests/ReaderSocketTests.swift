import Darwin
import Foundation
import Testing
@testable import Whenkit

private func waitForInput(_ fd: Int32) throws {
    var descriptor = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
    try #require(poll(&descriptor, 1, 3000) == 1)
}

@Test func unsupportedVersionsReturnOnlyDenialsOnTheSameConnection() throws {
    let path = "/tmp/whenkit-\(UUID().uuidString)"
    let listener = socket(AF_UNIX, SOCK_STREAM, 0)
    try #require(listener >= 0)
    defer { close(listener) }
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
    let bound = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            Darwin.bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    try #require(bound == 0)
    defer { unlink(path) }
    try #require(listen(listener, 1) == 0)
    let done = DispatchSemaphore(value: 0)
    DispatchQueue.global().async {
        defer { done.signal() }
        do { try serveReader(path: path) } catch { Issue.record(error) }
    }
    try waitForInput(listener)
    let peer = accept(listener, nil, nil)
    try #require(peer >= 0)
    let stream = FileHandle(fileDescriptor: peer, closeOnDealloc: true)
    defer { try? stream.close() }
    for version in [0, 99] {
        let request = #"{"v":\#(version),"id":"r\#(version)","op":"inventory"}"#
        try stream.write(contentsOf: Data((request + "\n").utf8))
        var reply = Data()
        while reply.last != 10 {
            try waitForInput(peer)
            let chunk = stream.availableData
            try #require(!chunk.isEmpty)
            reply.append(chunk)
        }
        let response = try #require(JSONSerialization.jsonObject(with: reply) as? NSDictionary)
        #expect(response == ["v": 1, "id": "r\(version)", "status": "denied"] as NSDictionary)
    }
    let joined = """
    {"v":0,"id":"one","op":"inventory"}
    {"v":0,"id":"two","op":"inventory"}

    """
    try stream.write(contentsOf: Data(joined.utf8))
    var replies = Data()
    while replies.filter({ $0 == 10 }).count < 2 {
        try waitForInput(peer)
        let chunk = stream.availableData
        try #require(!chunk.isEmpty)
        replies.append(chunk)
    }
    let frames = replies.split(separator: 10)
    try #require(frames.count == 2)
    for (frame, id) in zip(frames, ["one", "two"]) {
        let response = try #require(JSONSerialization.jsonObject(with: Data(frame)) as? NSDictionary)
        #expect(response == ["v": 1, "id": id, "status": "denied"] as NSDictionary)
    }
    try #require(shutdown(peer, SHUT_WR) == 0)
    #expect(done.wait(timeout: .now() + 3) == .success)
}
