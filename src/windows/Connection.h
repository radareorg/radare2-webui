#pragma once

#include <windows.h>
#include <optional>
#include <string>
#include <vector>

std::wstring findExecutable(const std::wstring &binary);
std::wstring quote(const std::wstring &value);

struct ServerUrl {
    std::wstring text, scheme, host;
    DWORD port = 0;

    static std::optional<ServerUrl> parse(const std::wstring &address);
    bool matches(const std::wstring &address) const;
    bool sameServer(const ServerUrl &other) const;
    std::wstring label() const;
    std::wstring path(const std::wstring &path) const;
};

struct AgentSession {
    std::wstring label;
    ServerUrl url;
};

class AgentSessionQuery {
    HANDLE process = nullptr, output = nullptr, job = nullptr;
    ULONGLONG deadline = 0;
    std::string data;

    void stop();
public:
    AgentSessionQuery() = default;
    AgentSessionQuery(const AgentSessionQuery &) = delete;
    AgentSessionQuery &operator=(const AgentSessionQuery &) = delete;
    ~AgentSessionQuery() { stop(); }
    bool start();
    bool poll(std::vector<AgentSession> &sessions);
};
