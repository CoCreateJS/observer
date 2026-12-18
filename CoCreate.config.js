module.exports = {
    "organizationId": "",
    "key": "",
    "host": "",
    "sources": [
        {
            "array": "files",
            "object": {
                "name": "index.html",
                "path": "/docs/observer",
                "pathname": "/docs/observer/index.html",
                "src": "{{./docs/index.html}}",
                "host": [
                    "*"
                ],
                "directory": "observer",
                "content-type": "{{content-type}}",
                "public": "true"
            }
        }
    ]
};