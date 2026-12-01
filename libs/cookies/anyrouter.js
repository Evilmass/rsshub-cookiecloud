export default {
    "ANYROUTER_SESSION": [
        {
            "domain": "anyrouter.top",
            "name": "session",
            "path": "/"
        }
    ],
    "ANYROUTER_REFRESH_TOKEN": [
        {
            "domain": "anyrouter.top",
            "name": "new_api_refresh",
            "path": "/api/user/auth"
        }
    ],
    "ANYROUTER_COOKIES": [
        {
            "domain": "anyrouter.top",
            "name": ["session", "new_api_refresh", "new_api_has_session"]
        }
    ]
};
