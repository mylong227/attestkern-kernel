pub(crate) struct ArithmeticParser<'a> {
    text: &'a [u8],
    position: usize,
    depth: usize,
}

impl ArithmeticParser<'_> {
    pub(crate) fn evaluate(text: &str) -> Result<String, String> {
        if text.len() > 65_536 {
            return Err("expression too large".into());
        }
        let mut parser = ArithmeticParser {
            text: text.as_bytes(),
            position: 0,
            depth: 0,
        };
        let result = parser.sum()?;
        parser.whitespace();
        if parser.position != parser.text.len() || !result.is_finite() {
            return Err("invalid or nonfinite expression".into());
        }
        Ok(result.to_string())
    }

    fn sum(&mut self) -> Result<f64, String> {
        let mut result = self.product()?;
        loop {
            self.whitespace();
            match self.peek() {
                Some(b'+') => {
                    self.position += 1;
                    result += self.product()?;
                }
                Some(b'-') => {
                    self.position += 1;
                    result -= self.product()?;
                }
                _ => return Ok(result),
            }
        }
    }

    fn product(&mut self) -> Result<f64, String> {
        let mut result = self.factor()?;
        loop {
            self.whitespace();
            match self.peek() {
                Some(b'*') => {
                    self.position += 1;
                    result *= self.factor()?;
                }
                Some(b'/') => {
                    self.position += 1;
                    result /= self.factor()?;
                }
                _ => return Ok(result),
            }
        }
    }

    fn factor(&mut self) -> Result<f64, String> {
        self.depth += 1;
        if self.depth > 64 {
            return Err("expression nesting limit exceeded".into());
        }
        self.whitespace();
        let result = match self.peek() {
            Some(b'+') => {
                self.position += 1;
                self.factor()?
            }
            Some(b'-') => {
                self.position += 1;
                -self.factor()?
            }
            Some(b'(') => {
                self.position += 1;
                let result = self.sum()?;
                self.whitespace();
                if self.peek() != Some(b')') {
                    return Err("missing closing parenthesis".into());
                }
                self.position += 1;
                result
            }
            _ => self.number()?,
        };
        self.depth -= 1;
        Ok(result)
    }

    fn number(&mut self) -> Result<f64, String> {
        let start = self.position;
        while self
            .peek()
            .is_some_and(|ch| ch.is_ascii_digit() || ch == b'.')
        {
            self.position += 1;
        }
        if self.peek().is_some_and(|ch| ch == b'e' || ch == b'E') {
            self.position += 1;
            if self.peek().is_some_and(|ch| ch == b'+' || ch == b'-') {
                self.position += 1;
            }
            while self.peek().is_some_and(|ch| ch.is_ascii_digit()) {
                self.position += 1;
            }
        }
        std::str::from_utf8(&self.text[start..self.position])
            .map_err(|e| e.to_string())?
            .parse::<f64>()
            .map_err(|_| "invalid arithmetic number".into())
    }

    fn whitespace(&mut self) {
        while self.peek().is_some_and(|ch| ch.is_ascii_whitespace()) {
            self.position += 1;
        }
    }
    fn peek(&self) -> Option<u8> {
        self.text.get(self.position).copied()
    }
}
