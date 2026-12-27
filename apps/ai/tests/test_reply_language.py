import pytest

from app.agent.tools import reply_language


@pytest.mark.parametrize(
    "message",
    [
        "order paneer masala",
        "chole bhature please",
        "get me a biryani",
        "add one masala dosa",
        "what is in my cart?",
        "do it",
        "yes",
    ],
)
def test_english_messages_are_answered_in_english(message: str) -> None:
    assert reply_language(message) == "English"


@pytest.mark.parametrize(
    "message",
    [
        "mujhe paneer masala chahiye",
        "ek masala dosa add kar do",
        "Haan, order kar do",
        "nahi",
        "cart mein kya hai?",
        "मुझे पनीर चाहिए",
    ],
)
def test_hinglish_messages_are_answered_in_hinglish(message: str) -> None:
    assert reply_language(message) == "Hinglish"
